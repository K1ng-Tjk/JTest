import { Hono } from "hono";
import { drizzle } from "drizzle-orm/d1";
import { eq, and, desc, or, ne } from "drizzle-orm";
import * as schema from "./database/schema";
import { createId } from "@paralleldrive/cuid2";
import bcrypt from "bcryptjs";

type Env = { DB: D1Database; SESSION_SECRET?: string; ADMIN_BOOTSTRAP_TOKEN?: string; GEMINI_API_KEY?: string; GEMINI_MODEL?: string };
const app = new Hono<{ Bindings: Env; Variables: { authUser: typeof schema.users.$inferSelect } }>();

function db(c: any) {
  return drizzle(c.env.DB, { schema });
}

function genId() {
  return crypto.randomUUID();
}

function now() {
  return Math.floor(Date.now() / 1000);
}

const TOTP_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Encode(bytes: Uint8Array): string {
  let bits = 0, value = 0, output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { output += TOTP_ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) output += TOTP_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}
function base32Decode(input: string): Uint8Array {
  let bits = 0, value = 0; const output: number[] = [];
  for (const char of input.replace(/=+$/g, "").toUpperCase()) {
    const index = TOTP_ALPHABET.indexOf(char);
    if (index < 0) throw new Error("Invalid base32 secret");
    value = (value << 5) | index; bits += 5;
    if (bits >= 8) { output.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(output);
}
async function encryptTotpSecret(c: any, secret: string): Promise<string> {
  if (!c.env.SESSION_SECRET || c.env.SESSION_SECRET.length < 32) throw new Error("SESSION_SECRET must contain at least 32 characters");
  const material = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(c.env.SESSION_SECRET));
  const key = await crypto.subtle.importKey("raw", material, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(secret));
  const toB64 = (v: Uint8Array) => btoa(String.fromCharCode(...v));
  return toB64(iv) + "." + toB64(new Uint8Array(encrypted));
}
async function decryptTotpSecret(c: any, stored: string): Promise<string> {
  if (!c.env.SESSION_SECRET || c.env.SESSION_SECRET.length < 32) throw new Error("SESSION_SECRET must contain at least 32 characters");
  const [ivPart, dataPart] = stored.split(".");
  const fromB64 = (v: string) => Uint8Array.from(atob(v), ch => ch.charCodeAt(0));
  const material = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(c.env.SESSION_SECRET));
  const key = await crypto.subtle.importKey("raw", material, "AES-GCM", false, ["decrypt"]);
  const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(ivPart) }, key, fromB64(dataPart));
  return new TextDecoder().decode(clear);
}
async function verifyTotp(secret: string, code: string): Promise<boolean> {
  if (!/^\d{6}$/.test(code)) return false;
  const key = await crypto.subtle.importKey("raw", base32Decode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const counter = Math.floor(Date.now() / 30000);
  for (let offset = -1; offset <= 1; offset++) {
    const buffer = new ArrayBuffer(8); new DataView(buffer).setBigUint64(0, BigInt(counter + offset), false);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, buffer));
    const index = mac[mac.length - 1] & 15;
    const binary = ((mac[index] & 127) << 24) | ((mac[index + 1] & 255) << 16) | ((mac[index + 2] & 255) << 8) | (mac[index + 3] & 255);
    if ((binary % 1_000_000).toString().padStart(6, "0") === code) return true;
  }
  return false;
}

async function consumeRequestQuota(c: any, id: string, windowStart: number, limit: number) {
  const row = await c.env.DB.prepare(
    "INSERT INTO request_rate_limits (id, window_start, request_count) VALUES (?, ?, 1) " +
    "ON CONFLICT(id) DO UPDATE SET " +
    "window_start = CASE WHEN request_rate_limits.window_start < excluded.window_start THEN excluded.window_start ELSE request_rate_limits.window_start END, " +
    "request_count = CASE WHEN request_rate_limits.window_start < excluded.window_start THEN 1 ELSE request_rate_limits.request_count + 1 END " +
    "WHERE request_rate_limits.window_start < excluded.window_start OR request_rate_limits.request_count < ? " +
    "RETURNING request_count"
  ).bind(id, windowStart, limit).first<{ request_count: number }>();
  return Boolean(row);
}

function legacyPasswordHash(password: string): string {
  let hash = 0;
  for (let i = 0; i < password.length; i++) {
    hash = ((hash << 5) - hash) + password.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(16) + password.length.toString(16) + "jtest";
}

async function issueSession(c: any, userId: string) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const tokenHash = [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, "0")).join("");
  const d = db(c);
  await d.insert(schema.authSessions).values({
    id: tokenHash, userId, createdAt: now(), expiresAt: now() + 60 * 60 * 24 * 14,
  });
  c.header("Set-Cookie", `jtest_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=1209600`);
}

function clearSession(c: any) {
  c.header("Set-Cookie", "jtest_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0");
}

// ===================== J AI (Gemini) =====================
// Public guest endpoint: no Google or J-Test account is required.
// Abuse protection is enforced in D1 before calling the paid provider.
const jaiCorsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "no-store",
};
app.use("/api/ai/chat", async (c, next) => {
  await next();
  for (const [key, value] of Object.entries(jaiCorsHeaders)) c.header(key, value);
});
app.options("/api/ai/chat", (c) => new Response(null, { status: 204, headers: jaiCorsHeaders }));

app.post("/api/ai/chat", async (c) => {
  try {
    const apiKey = c.env.GEMINI_API_KEY;
    if (!apiKey) return c.json({ error: "J AI временно не настроен. Серверный ключ Gemini ещё не подключён." }, 503);

    const body = await c.req.json();
    const messages = body?.messages;
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > 10) {
      return c.json({ error: "Некорректная история диалога" }, 400);
    }
    let totalChars = 0;
    const contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> = [];
    for (const message of messages) {
      if (!message || !["user", "model"].includes(message.role) || typeof message.text !== "string") {
        return c.json({ error: "Некорректное сообщение" }, 400);
      }
      const value = message.text.trim();
      if (!value || value.length > 2000) return c.json({ error: "Сообщение должно содержать от 1 до 2000 символов" }, 400);
      totalChars += value.length;
      contents.push({ role: message.role, parts: [{ text: value }] });
    }
    if (totalChars > 8000 || contents[contents.length - 1]?.role !== "user") {
      return c.json({ error: "Слишком длинный диалог или отсутствует вопрос" }, 400);
    }

    // Per-IP guest quotas: 8 requests/minute and 50 requests/UTC day.
    const clientIp = c.req.header("CF-Connecting-IP") || "unknown";
    const ipDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(clientIp));
    const rateId = [...new Uint8Array(ipDigest)].map(v => v.toString(16).padStart(2, "0")).join("");
    const minuteStart = Math.floor(now() / 60) * 60;
    const dayStart = Math.floor(now() / 86400) * 86400;
    const minuteQuota = await consumeRequestQuota(c, "jai-minute:" + rateId, minuteStart, 8);
    if (!minuteQuota) return c.json({ error: "Слишком много запросов. Подожди минуту и попробуй снова." }, 429);
    const dailyQuota = await consumeRequestQuota(c, "jai-day:" + rateId, dayStart, 50);
    if (!dailyQuota) return c.json({ error: "Дневной лимит J AI для этого интернет-подключения исчерпан. Попробуй завтра." }, 429);

    const systemInstruction = "Ты — J AI, учебный помощник J-Test. Отвечай на языке пользователя (русском, таджикском или английском), точно, ясно и по существу. Объясняй учебные темы и ошибки пошагово. Если вопрос неоднозначен, уточни. Не выдумывай факты и источники. Не утверждай, что видишь тесты, профиль или базу J-Test, если их содержание не передано. Не проси пароли, коды подтверждения или личные данные. Соблюдай возрастную безопасность: ответы должны быть подходящими для подростков; не предоставляй сексуальный контент, подробности самоповреждения, инструкции по оружию, опасным веществам или рискованным действиям.";
    const model = (c.env.GEMINI_MODEL || "gemini-3.8-flash").replace(/[^a-zA-Z0-9._-]/g, "");
    const upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents,
        generationConfig: { temperature: 0.5, maxOutputTokens: 1200 },
      }),
    });
    if (!upstream.ok) {
      return c.json({ error: upstream.status === 429 ? "Лимит запросов Gemini исчерпан. Попробуйте позже." : "Сервис Gemini временно недоступен." }, upstream.status === 429 ? 429 : 502);
    }
    const result: any = await upstream.json();
    const answer = result?.candidates?.[0]?.content?.parts?.map((part: any) => typeof part.text === "string" ? part.text : "").join("").trim();
    if (!answer) return c.json({ error: "Gemini не вернул текстовый ответ. Попробуйте переформулировать вопрос." }, 502);
    return c.json({ answer });
  } catch {
    return c.json({ error: "Не удалось получить ответ J AI. Проверьте соединение и повторите попытку." }, 502);
  }
});

// ===================== AUTH =====================

// One-time first-admin bootstrap. Disabled unless a long random secret is configured.
app.post("/api/auth/bootstrap-admin", async (c) => {
  try {
    const { token, phone, password, firstName, lastName } = await c.req.json();
    if (!c.env.ADMIN_BOOTSTRAP_TOKEN || typeof token !== "string" || token !== c.env.ADMIN_BOOTSTRAP_TOKEN) return c.json({ error: "Недействительный токен первоначальной настройки" }, 403);
    if (typeof phone !== "string" || !/^\+992\d{9}$/.test(phone) || typeof password !== "string" || password.length < 14 || password.length > 256 || typeof firstName !== "string" || !firstName.trim() || firstName.length > 100 || typeof lastName !== "string" || !lastName.trim() || lastName.length > 100) return c.json({ error: "Проверьте номер, имя и пароль (не менее 14 символов)" }, 400);
    const ip = c.req.header("CF-Connecting-IP") || "unknown";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
    const key = [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, "0")).join("");
    if (!await consumeRequestQuota(c, "admin-bootstrap:" + key, Math.floor(now() / 3600) * 3600, 3)) return c.json({ error: "Превышен лимит первоначальной настройки" }, 429);
    const d = db(c);
    const admins = await d.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.role, "admin"));
    if (admins.length) return c.json({ error: "Первый администратор уже создан. Bootstrap закрыт." }, 409);
    const id = genId();
    await d.insert(schema.users).values({ id, phone, password: await bcrypt.hash(password, 12), firstName: firstName.trim(), lastName: lastName.trim(), role: "admin", createdAt: now(), lastSeen: now(), adminTotpEnabled: false });
    return c.json({ success: true, message: "Первый администратор создан. Войдите и сразу включите двухфакторную защиту." }, 201);
  } catch {
    return c.json({ error: "Не удалось создать первого администратора" }, 500);
  }
});

app.post("/api/auth/register", async (c) => {
  try {
    const { phone, password, firstName, lastName, middleName, gender, birthDate, email } = await c.req.json();
    if ([phone, password, firstName, lastName].some(v => typeof v !== "string") || password.length > 256 || phone.length > 32) return c.json({ error: "Некорректные регистрационные данные" }, 400);
    const registerIp = c.req.header("CF-Connecting-IP") || "unknown";
    const registerDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(registerIp));
    const registerId = [...new Uint8Array(registerDigest)].map(v => v.toString(16).padStart(2, "0")).join("");
    const hourStart = Math.floor(now() / 3600) * 3600;
    if (!await consumeRequestQuota(c, "register:" + registerId, hourStart, 10)) {
      return c.json({ error: "Слишком много попыток регистрации. Попробуйте позже." }, 429);
    }
    
    if (!phone || !password || !firstName || !lastName || String(password).length < 12) {
      return c.json({ error: "Заполните обязательные поля. Пароль должен содержать не менее 12 символов." }, 400);
    }
    
    if (!phone.startsWith("+992")) {
      return c.json({ error: "Номер должен начинаться с +992" }, 400);
    }
    
    const d = db(c);
    const existing = await d.select().from(schema.users).where(eq(schema.users.phone, phone)).get();
    if (existing) {
      return c.json({ error: "Этот номер уже зарегистрирован" }, 400);
    }
    
    const id = genId();
    const hashedPwd = await bcrypt.hash(password, 12);
    
    await d.insert(schema.users).values({
      id,
      phone,
      password: hashedPwd,
      firstName,
      lastName,
      middleName: middleName || null,
      gender: gender || null,
      birthDate: birthDate || null,
      email: email || null,
      role: "student",
      createdAt: now(),
      lastSeen: now(),
    });
    
    const user = await d.select().from(schema.users).where(eq(schema.users.id, id)).get();
    const { password: _, adminTotpSecret: __, adminTotpPendingSecret: ___, ...safeUser } = user!;
    await issueSession(c, id);
    return c.json({ user: safeUser });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.post("/api/auth/login", async (c) => {
  try {
    const { phone, password, totp } = await c.req.json();
    if (typeof phone !== "string" || typeof password !== "string" || password.length > 256 || phone.length > 32) return c.json({ error: "Некорректные данные входа" }, 400);
    const ip = c.req.header("CF-Connecting-IP") || "unknown";
    const phoneKey = phone.trim();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip + ":" + phoneKey));
    const rateKey = [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, "0")).join("");
    const loginWindow = Math.floor(now() / 900) * 900;
    const ipDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
    const ipKey = [...new Uint8Array(ipDigest)].map(v => v.toString(16).padStart(2, "0")).join("");
    if (!await consumeRequestQuota(c, "login-ip:" + ipKey, loginWindow, 30) ||
        !await consumeRequestQuota(c, "login-user:" + rateKey, loginWindow, 8)) {
      return c.json({ error: "Слишком много попыток входа. Подождите 15 минут." }, 429);
    }
    const d = db(c);
    
    const user = await d.select().from(schema.users).where(eq(schema.users.phone, phone)).get();
    if (!user) return c.json({ error: "Неверный номер или пароль" }, 401);
    if (user.isBanned) return c.json({ error: "Аккаунт заблокирован: " + (user.banReason || "") }, 403);
    
    const isBcrypt = /^\$2[aby]\$/.test(user.password);
    const valid = isBcrypt ? await bcrypt.compare(password, user.password) : user.password === legacyPasswordHash(password);
    if (!valid) return c.json({ error: "Неверный номер или пароль" }, 401);
    if (!isBcrypt) {
      const upgraded = await bcrypt.hash(password, 12);
      await d.update(schema.users).set({ password: upgraded }).where(eq(schema.users.id, user.id));
    }
    if (user.role === "admin" && user.adminTotpEnabled) {
      if (typeof totp !== "string" || !user.adminTotpSecret) return c.json({ requiresTwoFactor: true }, 200);
      const storedSecret = await decryptTotpSecret(c, user.adminTotpSecret);
      if (!await verifyTotp(storedSecret, totp)) return c.json({ error: "Неверный код двухфакторной аутентификации" }, 401);
    }
    
    await d.update(schema.users).set({ lastSeen: now() }).where(eq(schema.users.id, user.id));
    const { password: _, adminTotpSecret: __, adminTotpPendingSecret: ___, ...safeUser } = user;
    await issueSession(c, user.id);
    return c.json({ user: safeUser, twoFactorSetupRequired: user.role === "admin" && !user.adminTotpEnabled });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});


// Server-side session authentication. All API routes below this point require a valid session.
app.post("/api/auth/logout", async (c) => {
  const token = (c.req.header("Cookie") || "").split(";").map(v => v.trim()).find(v => v.startsWith("jtest_session="))?.slice("jtest_session=".length);
  if (token) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const tokenHash = [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, "0")).join("");
    await db(c).delete(schema.authSessions).where(eq(schema.authSessions.id, tokenHash));
  }
  clearSession(c);
  return c.json({ success: true });
});

app.use("/api/*", async (c, next) => {
  if (c.req.path === "/api/auth/login" || c.req.path === "/api/auth/register" || c.req.path === "/api/auth/logout" || c.req.path === "/api/auth/bootstrap-admin") return next();
  const token = (c.req.header("Cookie") || "").split(";").map(v => v.trim()).find(v => v.startsWith("jtest_session="))?.slice("jtest_session=".length);
  if (!token) return c.json({ error: "Требуется вход в аккаунт" }, 401);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const tokenHash = [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, "0")).join("");
  const d = db(c);
  const session = await d.select().from(schema.authSessions).where(eq(schema.authSessions.id, tokenHash)).get();
  if (!session || session.expiresAt <= now()) {
    if (session) await d.delete(schema.authSessions).where(eq(schema.authSessions.id, tokenHash));
    clearSession(c);
    return c.json({ error: "Сессия истекла. Войдите снова." }, 401);
  }
  const user = await d.select().from(schema.users).where(eq(schema.users.id, session.userId)).get();
  if (!user || user.isBanned) {
    await d.delete(schema.authSessions).where(eq(schema.authSessions.id, tokenHash));
    clearSession(c);
    return c.json({ error: "Доступ к аккаунту запрещён" }, 403);
  }
  c.set("authUser", user);
  const path = c.req.path;
  const method = c.req.method;
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("X-Frame-Options", "DENY");
  c.header("Cache-Control", "no-store");
  if (user.role === "admin" && !user.adminTotpEnabled && !path.startsWith("/api/admin/2fa/")) {
    return c.json({ error: "Сначала настройте двухфакторную защиту администратора" }, 403);
  }
  if (path.startsWith("/api/users/") && method === "PUT" && !path.endsWith("/ban") && !path.endsWith("/role")) {
    const targetId = path.split("/")[3];
    if (targetId !== user.id && user.role !== "admin") return c.json({ error: "Можно изменять только свой профиль" }, 403);
  }
  if (path === "/api/sessions" && method === "GET") {
    const requestedUser = c.req.query("userId");
    if (user.role !== "admin" && requestedUser !== user.id) return c.json({ error: "Нет доступа к чужой истории" }, 403);
  }
  if (path.startsWith("/api/sessions/") && path !== "/api/sessions" && user.role !== "admin") {
    const sessionId = path.split("/")[3];
    const owned = await d.select().from(schema.testSessions).where(eq(schema.testSessions.id, sessionId)).get();
    if (!owned || owned.userId !== user.id) return c.json({ error: "Сессия не найдена" }, 404);
  }
  if (path === "/api/retake-requests" && method === "GET" && user.role !== "admin") {
    if (c.req.query("userId") !== user.id) return c.json({ error: "Нет доступа к чужим запросам" }, 403);
  }
  if (path === "/api/exam-resets" && method === "GET" && user.role !== "admin") {
    if (c.req.query("userId") !== user.id) return c.json({ error: "Нет доступа к чужим пересдачам" }, 403);
  }
  if (path === "/api/exam-resets" && method === "POST" && user.role !== "admin") {
    return c.json({ error: "Недостаточно прав" }, 403);
  }
  if (path === "/api/messages" && method === "GET" && c.req.query("userId") !== user.id) {
    return c.json({ error: "Нет доступа к чужим сообщениям" }, 403);
  }
  if (path.startsWith("/api/messages/") && method === "DELETE" && user.role !== "admin") {
    const message = await d.select().from(schema.messages).where(eq(schema.messages.id, path.split("/")[3])).get();
    if (!message || (message.senderId !== user.id && message.receiverId !== user.id)) return c.json({ error: "Сообщение не найдено" }, 404);
  }
  if (method === "POST" && ["/api/sessions", "/api/retake-requests"].includes(path)) {
    const payload = await c.req.raw.clone().json().catch(() => ({})) as { userId?: string };
    if (payload.userId !== user.id) return c.json({ error: "Недопустимый пользователь" }, 403);
  }
  if (path === "/api/messages" && method === "POST") {
    const payload = await c.req.raw.clone().json().catch(() => ({})) as { senderId?: string };
    if (payload.senderId !== user.id) return c.json({ error: "Отправитель не совпадает с сессией" }, 403);
  }
  const adminOnly = (path === "/api/users" && method === "GET") ||
    (/^\/api\/users\/[^/]+\/(ban|role)$/.test(path)) ||
    (/^\/api\/tests\/[^/]+$/.test(path) && method === "DELETE") ||
    (path === "/api/retake-requests" && method === "GET" && !c.req.query("userId")) ||
    (/^\/api\/retake-requests\/[^/]+$/.test(path) && method === "PUT") ||
    (path === "/api/exam-resets" && method === "POST") ||
    (path === "/api/exam-resets" && method === "GET" && !c.req.query("userId"));
  const managerOrAdmin = (path === "/api/tests" && method === "POST") ||
    (/^\/api\/tests\/[^/]+$/.test(path) && method === "PUT");
  if (adminOnly && user.role !== "admin") return c.json({ error: "Недостаточно прав" }, 403);
  if (managerOrAdmin && !["admin", "manager"].includes(user.role)) return c.json({ error: "Недостаточно прав" }, 403);
  if (/^\/api\/tests\/[^/]+$/.test(path) && method === "PUT" && user.role === "manager") {
    const testId = path.split("/")[3];
    const targetTest = await d.select().from(schema.tests).where(eq(schema.tests.id, testId)).get();
    if (!targetTest || targetTest.authorId !== user.id) return c.json({ error: "Менеджер может редактировать только собственные тесты" }, 403);
  }
  await next();
});

// Administrator TOTP enrollment and recovery controls.
app.post("/api/admin/2fa/setup", async (c) => {
  try {
    const user = c.get("authUser");
    if (user.role !== "admin" || user.adminTotpEnabled) return c.json({ error: "Настройка недоступна" }, 403);
    const secret = base32Encode(crypto.getRandomValues(new Uint8Array(20)));
    const encrypted = await encryptTotpSecret(c, secret);
    await db(c).update(schema.users).set({ adminTotpPendingSecret: encrypted }).where(eq(schema.users.id, user.id));
    const label = encodeURIComponent("J-Test:" + user.phone);
    const uri = "otpauth://totp/" + label + "?secret=" + secret + "&issuer=J-Test&algorithm=SHA1&digits=6&period=30";
    return c.json({ secret, otpauthUri: uri });
  } catch {
    return c.json({ error: "Не удалось подготовить двухфакторную защиту. Проверьте SESSION_SECRET." }, 503);
  }
});

app.post("/api/admin/2fa/enable", async (c) => {
  try {
    const user = c.get("authUser");
    const { code } = await c.req.json();
    if (user.role !== "admin" || user.adminTotpEnabled || typeof code !== "string" || !user.adminTotpPendingSecret) return c.json({ error: "Сначала запросите секрет настройки" }, 400);
    if (!await consumeRequestQuota(c, "totp-enroll:" + user.id, Math.floor(now() / 900) * 900, 5)) return c.json({ error: "Слишком много попыток. Повторите через 15 минут." }, 429);
    const secret = await decryptTotpSecret(c, user.adminTotpPendingSecret);
    if (!await verifyTotp(secret, code)) return c.json({ error: "Код не принят. Проверьте приложение-аутентификатор." }, 400);
    await db(c).update(schema.users).set({ adminTotpSecret: user.adminTotpPendingSecret, adminTotpPendingSecret: null, adminTotpEnabled: true }).where(eq(schema.users.id, user.id));
    return c.json({ success: true });
  } catch {
    return c.json({ error: "Не удалось включить двухфакторную защиту" }, 500);
  }
});

app.post("/api/admin/2fa/disable", async (c) => {
  try {
    const user = c.get("authUser");
    const { code } = await c.req.json();
    if (user.role !== "admin" || !user.adminTotpEnabled || !user.adminTotpSecret || typeof code !== "string") return c.json({ error: "Двухфакторная защита не включена" }, 400);
    if (!await consumeRequestQuota(c, "totp-disable:" + user.id, Math.floor(now() / 900) * 900, 5)) return c.json({ error: "Слишком много попыток. Повторите через 15 минут." }, 429);
    const secret = await decryptTotpSecret(c, user.adminTotpSecret);
    if (!await verifyTotp(secret, code)) return c.json({ error: "Неверный код подтверждения" }, 400);
    await db(c).update(schema.users).set({ adminTotpSecret: null, adminTotpPendingSecret: null, adminTotpEnabled: false }).where(eq(schema.users.id, user.id));
    return c.json({ success: true });
  } catch {
    return c.json({ error: "Не удалось отключить двухфакторную защиту" }, 500);
  }
});

app.put("/api/users/:id", async (c) => {
  try {
    const id = c.req.param("id");
    const body = await c.req.json();
    const d = db(c);
    
    const updates: any = {};
    for (const key of ["firstName", "lastName", "middleName", "gender", "birthDate", "email", "photo"]) {
      if (body[key] !== undefined && body[key] !== null && typeof body[key] !== "string") return c.json({ error: "Некорректные данные профиля" }, 400);
    }
    if (body.firstName !== undefined) { if (!body.firstName.trim() || body.firstName.length > 100) return c.json({ error: "Некорректное имя" }, 400); updates.firstName = body.firstName.trim(); }
    if (body.lastName !== undefined) { if (!body.lastName.trim() || body.lastName.length > 100) return c.json({ error: "Некорректная фамилия" }, 400); updates.lastName = body.lastName.trim(); }
    if (body.middleName !== undefined) { if (body.middleName?.length > 100) return c.json({ error: "Отчество слишком длинное" }, 400); updates.middleName = body.middleName; }
    if (body.gender !== undefined) { if (body.gender !== null && !["male", "female"].includes(body.gender)) return c.json({ error: "Некорректное значение пола" }, 400); updates.gender = body.gender; }
    if (body.birthDate !== undefined) { if (body.birthDate?.length > 20) return c.json({ error: "Некорректная дата рождения" }, 400); updates.birthDate = body.birthDate; }
    if (body.email !== undefined) { if (body.email?.length > 254 || (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email))) return c.json({ error: "Некорректный email" }, 400); updates.email = body.email; }
    if (body.photo !== undefined) { if (body.photo?.length > 2_000_000) return c.json({ error: "Изображение слишком большое" }, 400); updates.photo = body.photo; }
    
    await d.update(schema.users).set(updates).where(eq(schema.users.id, id));
    const user = await d.select().from(schema.users).where(eq(schema.users.id, id)).get();
    const { password: _, adminTotpSecret: __, adminTotpPendingSecret: ___, ...safeUser } = user!;
    return c.json({ user: safeUser });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.get("/api/users", async (c) => {
  try {
    const d = db(c);
    const allUsers = await d.select({
      id: schema.users.id,
      phone: schema.users.phone,
      firstName: schema.users.firstName,
      lastName: schema.users.lastName,
      middleName: schema.users.middleName,
      gender: schema.users.gender,
      email: schema.users.email,
      photo: schema.users.photo,
      role: schema.users.role,
      isBanned: schema.users.isBanned,
      banReason: schema.users.banReason,
      createdAt: schema.users.createdAt,
      lastSeen: schema.users.lastSeen,
    }).from(schema.users);
    return c.json({ users: allUsers });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.put("/api/users/:id/ban", async (c) => {
  try {
    const id = c.req.param("id");
    const { banned, reason } = await c.req.json();
    if (typeof banned !== "boolean" || (reason !== undefined && reason !== null && (typeof reason !== "string" || reason.length > 500))) return c.json({ error: "Некорректные параметры блокировки" }, 400);
    const d = db(c);
    
    // Cannot ban admin
    const user = await d.select().from(schema.users).where(eq(schema.users.id, id)).get();
    if (user?.role === "admin") {
      return c.json({ error: "Нельзя заблокировать администратора" }, 403);
    }
    
    await d.update(schema.users).set({ isBanned: banned, banReason: reason || null }).where(eq(schema.users.id, id));
    return c.json({ success: true });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.put("/api/users/:id/role", async (c) => {
  try {
    const id = c.req.param("id");
    const { role } = await c.req.json();
    if (!["student", "manager"].includes(role)) return c.json({ error: "Недопустимая роль" }, 400);
    const d = db(c);
    
    const user = await d.select().from(schema.users).where(eq(schema.users.id, id)).get();
    if (user?.role === "admin") {
      return c.json({ error: "Нельзя изменить роль администратора" }, 403);
    }
    
    await d.update(schema.users).set({ role }).where(eq(schema.users.id, id));
    return c.json({ success: true });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// ===================== TESTS =====================

app.get("/api/tests", async (c) => {
  try {
    const d = db(c);
    const userId = c.get("authUser").id;
    const scope = c.req.query("scope");
    const type = c.req.query("type");
    
    let query = d.select().from(schema.tests);
    const allTests = await query;
    
    let filtered = allTests;
    if (scope) filtered = filtered.filter(t => t.scope === scope);
    if (type) filtered = filtered.filter(t => t.type === type);
    
    // Personal: own tests OR approved shared
    if (userId) {
      filtered = filtered.filter(t => 
        t.authorId === userId || 
        (t.scope === "shared" && t.status === "approved") ||
        t.authorId === userId
      );
    }
    
    return c.json({ tests: filtered });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.get("/api/tests/:id", async (c) => {
  try {
    const id = c.req.param("id");
    const d = db(c);
    
    const test = await d.select().from(schema.tests).where(eq(schema.tests.id, id)).get();
    if (!test) return c.json({ error: "Тест не найден" }, 404);
    const viewer = c.get("authUser");
    if (viewer.role !== "admin" && test.authorId !== viewer.id && !(test.scope === "shared" && test.status === "approved")) {
      return c.json({ error: "Тест не найден" }, 404);
    }
    
    const qs = await d.select().from(schema.questions).where(eq(schema.questions.testId, id));
    const questionIds = qs.map(q => q.id);
    
    let ans: typeof schema.answers.$inferSelect[] = [];
    for (const qid of questionIds) {
      const qAnswers = await d.select().from(schema.answers).where(eq(schema.answers.questionId, qid));
      ans = [...ans, ...qAnswers];
    }
    
    const safeAnswers = ["admin", "manager"].includes(viewer.role) ? ans : ans.map(({ isCorrect, ...answer }) => answer);
    return c.json({ test, questions: qs, answers: safeAnswers });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.post("/api/tests", async (c) => {
  try {
    const body = await c.req.json();
    const { title, description, type, scope, timeLimit, passingScore, questions: qs } = body;
    const authorId = c.get("authUser").id;
    if (typeof title !== "string" || !title.trim() || title.length > 200 || !Array.isArray(qs) || qs.length < 1 || qs.length > 1000) return c.json({ error: "Некорректное содержание теста" }, 400);
    if (!["training", "exam", "rating1", "rating2"].includes(type || "training") || !["personal", "shared"].includes(scope || "personal")) return c.json({ error: "Недопустимый тип или область публикации теста" }, 400);
    if (qs.some((q: any) => !q || typeof q.text !== "string" || !q.text.trim() || q.text.length > 5000 || !Array.isArray(q.answers) || q.answers.length < 2 || q.answers.length > 20 || q.answers.some((a: any) => !a || typeof a.text !== "string" || !a.text.trim() || a.text.length > 2000) || !q.answers.some((a: any) => a.isCorrect === true))) return c.json({ error: "Каждый вопрос должен иметь текст, минимум два варианта и правильный ответ" }, 400);
    if (timeLimit !== undefined && timeLimit !== null && (!Number.isInteger(timeLimit) || timeLimit < 1 || timeLimit > 1440)) return c.json({ error: "Лимит времени должен быть от 1 до 1440 минут" }, 400);
    if (passingScore !== undefined && (!Number.isFinite(passingScore) || passingScore < 0 || passingScore > 100)) return c.json({ error: "Проходной балл должен быть от 0 до 100" }, 400);
    
    const d = db(c);
    const testId = genId();
    
    // Auto-approve personal tests, pending for shared
    const status = scope === "personal" ? "approved" : "pending";
    
    await d.insert(schema.tests).values({
      id: testId,
      title,
      description: description || null,
      authorId,
      type: type || "training",
      scope: scope || "personal",
      status,
      timeLimit: timeLimit || null,
      passingScore: passingScore || 60,
      createdAt: now(),
      updatedAt: now(),
    });
    
    // Insert questions and answers
    if (qs && qs.length > 0) {
      for (let i = 0; i < qs.length; i++) {
        const q = qs[i];
        const qId = genId();
        await d.insert(schema.questions).values({
          id: qId,
          testId,
          text: q.text,
          type: q.type || "single",
          order: i,
          explanation: q.explanation || null,
        });
        
        if (q.answers && q.answers.length > 0) {
          for (let j = 0; j < q.answers.length; j++) {
            const a = q.answers[j];
            await d.insert(schema.answers).values({
              id: genId(),
              questionId: qId,
              text: a.text,
              isCorrect: a.isCorrect || false,
              order: j,
            });
          }
        }
      }
    }
    
    return c.json({ testId, status });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.put("/api/tests/:id", async (c) => {
  try {
    const id = c.req.param("id");
    const body = await c.req.json();
    const d = db(c);
    
    const existingTest = await d.select().from(schema.tests).where(eq(schema.tests.id, id)).get();
    if (!existingTest) return c.json({ error: "Тест не найден" }, 404);
    if (body.timeLimit !== undefined && body.timeLimit !== null && (!Number.isInteger(body.timeLimit) || body.timeLimit < 1 || body.timeLimit > 1440)) return c.json({ error: "Лимит времени должен быть от 1 до 1440 минут" }, 400);
    if (body.passingScore !== undefined && (!Number.isFinite(body.passingScore) || body.passingScore < 0 || body.passingScore > 100)) return c.json({ error: "Проходной балл должен быть от 0 до 100" }, 400);
    if (body.questions !== undefined && (!Array.isArray(body.questions) || body.questions.length < 1 || body.questions.length > 1000)) return c.json({ error: "Некорректный список вопросов" }, 400);
    if (body.questions?.some((q: any) => !q || typeof q.text !== "string" || !q.text.trim() || q.text.length > 5000 || !Array.isArray(q.answers) || q.answers.length < 2 || q.answers.length > 20 || q.answers.some((a: any) => !a || typeof a.text !== "string" || !a.text.trim() || a.text.length > 2000) || !q.answers.some((a: any) => a.isCorrect === true))) return c.json({ error: "Каждый вопрос должен иметь текст, минимум два варианта и правильный ответ" }, 400);
    const updates: any = { updatedAt: now() };
    if (body.title !== undefined) {
      if (typeof body.title !== "string" || !body.title.trim() || body.title.length > 200) return c.json({ error: "Некорректное название теста" }, 400);
      updates.title = body.title.trim();
    }
    if (body.description !== undefined) updates.description = body.description;
    if (body.timeLimit !== undefined) updates.timeLimit = body.timeLimit;
    if (body.passingScore !== undefined) updates.passingScore = body.passingScore;
    if (body.status !== undefined) {
      const actor = c.get("authUser");
      if (actor.role !== "admin" || !["pending", "approved", "rejected"].includes(body.status)) {
        return c.json({ error: "Только администратор может менять статус публикации теста" }, 403);
      }
      updates.status = body.status;
    }
    
    await d.update(schema.tests).set(updates).where(eq(schema.tests.id, id));
    
    // Update questions if provided
    if (body.questions) {
      // Delete old questions and answers
      const oldQs = await d.select().from(schema.questions).where(eq(schema.questions.testId, id));
      for (const oq of oldQs) {
        await d.delete(schema.answers).where(eq(schema.answers.questionId, oq.id));
      }
      await d.delete(schema.questions).where(eq(schema.questions.testId, id));
      
      // Insert new
      for (let i = 0; i < body.questions.length; i++) {
        const q = body.questions[i];
        const qId = q.id || genId();
        await d.insert(schema.questions).values({
          id: qId,
          testId: id,
          text: q.text,
          type: q.type || "single",
          order: i,
          explanation: q.explanation || null,
        });
        
        if (q.answers) {
          for (let j = 0; j < q.answers.length; j++) {
            const a = q.answers[j];
            await d.insert(schema.answers).values({
              id: genId(),
              questionId: qId,
              text: a.text,
              isCorrect: a.isCorrect || false,
              order: j,
            });
          }
        }
      }
    }
    
    return c.json({ success: true });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.delete("/api/tests/:id", async (c) => {
  try {
    const id = c.req.param("id");
    const d = db(c);
    
    const qs = await d.select().from(schema.questions).where(eq(schema.questions.testId, id));
    for (const q of qs) {
      await d.delete(schema.answers).where(eq(schema.answers.questionId, q.id));
    }
    await d.delete(schema.questions).where(eq(schema.questions.testId, id));
    await d.delete(schema.tests).where(eq(schema.tests.id, id));
    
    return c.json({ success: true });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// ===================== SESSIONS =====================

app.post("/api/sessions", async (c) => {
  try {
    const { testId, requestedCount } = await c.req.json();
    const userId = c.get("authUser").id;
    if (typeof testId !== "string" || testId.length > 128) return c.json({ error: "Некорректный тест" }, 400);
    const d = db(c);
    const test = await d.select().from(schema.tests).where(eq(schema.tests.id, testId)).get();
    if (!test) return c.json({ error: "Тест не найден" }, 404);
    const actor = c.get("authUser");
    if (test.authorId !== actor.id && !(test.scope === "shared" && test.status === "approved") && !["admin", "manager"].includes(actor.role)) return c.json({ error: "Тест недоступен" }, 404);
    const allQuestions = await d.select().from(schema.questions).where(eq(schema.questions.testId, testId));
    if (!allQuestions.length) return c.json({ error: "В тесте нет вопросов" }, 400);
    const count = test.type === "training"
      ? Math.max(1, Math.min(allQuestions.length, Number.isFinite(Number(requestedCount)) ? Math.floor(Number(requestedCount)) : allQuestions.length))
      : Math.min(25, allQuestions.length);
    const pool = [...allQuestions];
    for (let i = pool.length - 1; i > 0; i--) {
      const random = new Uint32Array(1);
      crypto.getRandomValues(random);
      const j = random[0] % (i + 1);
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const questionIds = pool.slice(0, count).map(q => q.id);
    const id = genId();
    await d.insert(schema.testSessions).values({
      id, userId, testId, status: "in_progress", startedAt: now(),
      totalQuestions: questionIds.length, correctAnswers: 0, questionIds: JSON.stringify(questionIds),
    });
    return c.json({ sessionId: id, questionIds });
  } catch (e: any) {
    return c.json({ error: "Не удалось начать тест" }, 500);
  }
});

app.put("/api/sessions/:id/complete", async (c) => {
  try {
    const id = c.req.param("id");
    const { answers } = await c.req.json();
    if (!answers || typeof answers !== "object" || Array.isArray(answers) || Object.keys(answers).length > 1000) return c.json({ error: "Некорректные ответы" }, 400);
    const d = db(c);
    const session = await d.select().from(schema.testSessions).where(eq(schema.testSessions.id, id)).get();
    if (!session) return c.json({ error: "Сессия не найдена" }, 404);
    if (session.userId !== c.get("authUser").id) return c.json({ error: "Завершить тест может только его участник" }, 403);
    if (session.status !== "in_progress") return c.json({ error: "Тест уже завершён" }, 409);
    const test = await d.select().from(schema.tests).where(eq(schema.tests.id, session.testId)).get();
    if (test?.timeLimit && now() > session.startedAt + test.timeLimit * 60) {
      return c.json({ error: "Время теста истекло. Обратитесь к администратору, если требуется пересдача." }, 408);
    }
    const questionIds: string[] = JSON.parse(session.questionIds || "[]");
    if (!questionIds.length) return c.json({ error: "Сессия не содержит вопросов" }, 400);
    if (Object.keys(answers).some(qid => !questionIds.includes(qid))) return c.json({ error: "Ответ содержит неизвестный вопрос" }, 400);
    let correct = 0;
    for (const questionId of questionIds) {
      const selected = answers[questionId] ?? [];
      if (!Array.isArray(selected) || selected.some((v: unknown) => typeof v !== "string") || new Set(selected).size !== selected.length) {
        return c.json({ error: "Некорректный формат ответа" }, 400);
      }
      const questionAnswerRows = await d.select({ id: schema.answers.id, isCorrect: schema.answers.isCorrect }).from(schema.answers).where(eq(schema.answers.questionId, questionId));
      const allowedIds = new Set(questionAnswerRows.map(a => a.id));
      if (selected.some(answerId => !allowedIds.has(answerId))) return c.json({ error: "Ответ содержит вариант от другого вопроса" }, 400);
      const correctIds = questionAnswerRows.filter(a => a.isCorrect).map(a => a.id);
      if (!correctIds.length) return c.json({ error: "В тесте обнаружен вопрос без правильного ответа" }, 409);
      if (selected.length === correctIds.length && correctIds.every(answerId => selected.includes(answerId))) correct++;
    }
    const totalQuestions = questionIds.length;
    const score = Math.round((correct / totalQuestions) * 100);
    const completed = await d.update(schema.testSessions).set({
      score, totalQuestions, correctAnswers: correct, status: "completed",
      completedAt: now(), answers: JSON.stringify(answers),
    }).where(and(eq(schema.testSessions.id, id), eq(schema.testSessions.status, "in_progress"))).returning({ id: schema.testSessions.id });
    if (!completed.length) return c.json({ error: "Тест уже завершён" }, 409);
    return c.json({ success: true, score, totalQuestions, correctAnswers: correct });
  } catch (e: any) {
    return c.json({ error: "Не удалось завершить тест" }, 500);
  }
});

app.get("/api/sessions", async (c) => {
  try {
    const userId = c.req.query("userId");
    const testId = c.req.query("testId");
    const d = db(c);
    
    let allSessions = await d.select().from(schema.testSessions);
    if (userId) allSessions = allSessions.filter(s => s.userId === userId);
    if (testId) allSessions = allSessions.filter(s => s.testId === testId);
    
    return c.json({ sessions: allSessions });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// GET single session with questions+answers for review
app.get("/api/sessions/:id", async (c) => {
  try {
    const id = c.req.param("id");
    const d = db(c);
    const session = await d.select().from(schema.testSessions).where(eq(schema.testSessions.id, id)).get();
    if (!session) return c.json({ error: "Not found" }, 404);
    const viewer = c.get("authUser");
    if (session.status !== "completed" && !["admin", "manager"].includes(viewer.role)) return c.json({ error: "Ответы доступны после завершения теста" }, 403);
    const questions = await d.select().from(schema.questions).where(eq(schema.questions.testId, session.testId));
    const answers = await d.select().from(schema.answers);
    const filteredAnswers = answers.filter(a => questions.some(q => q.id === a.questionId));
    return c.json({ session, questions, answers: filteredAnswers });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// ===================== RATINGS =====================

app.get("/api/ratings", async (c) => {
  try {
    const ratingType = c.req.query("type") || "rating1";
    const d = db(c);
    
    const allRatings = await d.select().from(schema.ratings)
      .where(eq(schema.ratings.ratingType, ratingType));
    
    return c.json({ ratings: allRatings });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// ===================== MESSAGES =====================

app.get("/api/messages", async (c) => {
  try {
    const chatType = c.req.query("chatType");
    const userId = c.req.query("userId");
    const otherUserId = c.req.query("otherUserId");
    const d = db(c);
    
    let msgs = await d.select().from(schema.messages);
    
    if (chatType === "general") {
      msgs = msgs.filter(m => m.chatType === "general" && !m.isDeleted);
    } else if (chatType === "private") {
      if (!userId || !otherUserId) return c.json({ messages: [] }); // both required
      msgs = msgs.filter(m => 
        m.chatType === "private" && !m.isDeleted &&
        ((m.senderId === userId && m.receiverId === otherUserId) ||
         (m.senderId === otherUserId && m.receiverId === userId))
      );
    } else if (chatType === "admin" && userId) {
      msgs = msgs.filter(m => 
        m.chatType === "admin" && !m.isDeleted &&
        (m.senderId === userId || m.receiverId === userId)
      );
    }
    
    msgs.sort((a, b) => a.createdAt - b.createdAt);
    return c.json({ messages: msgs });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.post("/api/messages", async (c) => {
  try {
    const { chatType, senderId, receiverId, text, attachment, scheduledAt } = await c.req.json();
    const actor = c.get("authUser");
    if (senderId !== actor.id || !["general", "private", "admin"].includes(chatType)) return c.json({ error: "Недопустимый тип сообщения или отправитель" }, 400);
    if (typeof text !== "string" && typeof attachment !== "string") return c.json({ error: "Сообщение не может быть пустым" }, 400);
    if (typeof text === "string" && text.length > 5000) return c.json({ error: "Сообщение слишком длинное" }, 400);
    if (typeof attachment === "string" && attachment.length > 2_000_000) return c.json({ error: "Вложение превышает допустимый размер" }, 400);
    if (chatType === "private" && (typeof receiverId !== "string" || receiverId === actor.id || receiverId.length > 128)) return c.json({ error: "Укажите корректного получателя" }, 400);
    if (chatType === "admin" && actor.role !== "admin" && actor.role !== "student" && actor.role !== "manager") return c.json({ error: "Недостаточно прав" }, 403);
    if (scheduledAt !== undefined && scheduledAt !== null && (!Number.isInteger(scheduledAt) || scheduledAt < now() || scheduledAt > now() + 60 * 60 * 24 * 30)) return c.json({ error: "Недопустимое время отправки" }, 400);
    const d = db(c);
    
    const id = genId();
    await d.insert(schema.messages).values({
      id,
      chatType,
      senderId,
      receiverId: receiverId || null,
      text: text || null,
      attachment: attachment || null,
      isDeleted: false,
      scheduledAt: scheduledAt || null,
      createdAt: now(),
    });
    
    return c.json({ messageId: id });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.delete("/api/messages/:id", async (c) => {
  try {
    const id = c.req.param("id");
    const d = db(c);
    await d.update(schema.messages).set({ isDeleted: true }).where(eq(schema.messages.id, id));
    return c.json({ success: true });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// ===================== EXAM RESETS =====================

app.post("/api/exam-resets", async (c) => {
  try {
    const { userId, testId } = await c.req.json();
    if (typeof userId !== "string" || typeof testId !== "string" || userId.length > 128 || testId.length > 128) return c.json({ error: "Некорректные данные пересдачи" }, 400);
    const resetBy = c.get("authUser").id;
    const d = db(c);
    
    await d.insert(schema.examResets).values({
      id: genId(),
      userId,
      testId,
      resetBy,
      resetAt: now(),
    });
    
    return c.json({ success: true });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.get("/api/exam-resets", async (c) => {
  try {
    const userId = c.req.query("userId");
    const testId = c.req.query("testId");
    const d = db(c);
    
    let resets = await d.select().from(schema.examResets);
    if (userId) resets = resets.filter(r => r.userId === userId);
    if (testId) resets = resets.filter(r => r.testId === testId);
    
    return c.json({ resets });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// ===================== RETAKE REQUESTS =====================

// User requests retake
app.post("/api/retake-requests", async (c) => {
  try {
    const { userId, testId, testType, reason } = await c.req.json();
    const actor = c.get("authUser");
    if (userId !== actor.id || typeof testId !== "string" || testId.length > 128 || !["exam", "rating1", "rating2"].includes(testType || "exam") || (reason !== undefined && reason !== null && (typeof reason !== "string" || reason.length > 1000))) return c.json({ error: "Некорректный запрос на пересдачу" }, 400);
    const d = db(c);
    const targetTest = await d.select().from(schema.tests).where(eq(schema.tests.id, testId)).get();
    if (!targetTest) return c.json({ error: "Тест не найден" }, 404);
    // Check no pending request already
    const existing = await d.select().from(schema.retakeRequests);
    const dup = existing.find(r => r.userId === userId && r.testId === testId && r.status === "pending");
    if (dup) return c.json({ error: "Запрос уже отправлен, ожидайте" }, 400);

    const id = genId();
    await d.insert(schema.retakeRequests).values({
      id, userId, testId, testType: testType || "exam",
      reason: reason || null,
      status: "pending",
      requestedAt: now(),
    });
    return c.json({ id });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// Get all retake requests (admin) or user's own
app.get("/api/retake-requests", async (c) => {
  try {
    const userId = c.req.query("userId");
    const status = c.req.query("status");
    const d = db(c);
    let reqs = await d.select().from(schema.retakeRequests);
    if (userId) reqs = reqs.filter(r => r.userId === userId);
    if (status) reqs = reqs.filter(r => r.status === status);
    reqs.sort((a, b) => b.requestedAt - a.requestedAt);
    return c.json({ requests: reqs });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// Admin approves or rejects retake request
app.put("/api/retake-requests/:id", async (c) => {
  try {
    const id = c.req.param("id");
    const { status } = await c.req.json();
    if (status !== "approved" && status !== "rejected") return c.json({ error: "Недопустимый статус запроса" }, 400);
    const reviewedBy = c.get("authUser").id;
    const d = db(c);

    const req = await d.select().from(schema.retakeRequests).where(eq(schema.retakeRequests.id, id)).get();
    if (!req) return c.json({ error: "Запрос не найден" }, 404);
    if (req.status !== "pending") return c.json({ error: "Этот запрос уже рассмотрен" }, 409);

    const reviewed = await d.update(schema.retakeRequests).set({
      status,
      reviewedAt: now(),
      reviewedBy,
    }).where(and(eq(schema.retakeRequests.id, id), eq(schema.retakeRequests.status, "pending"))).returning({ id: schema.retakeRequests.id });
    if (!reviewed.length) return c.json({ error: "Этот запрос уже рассмотрен" }, 409);

    // If approved — create an exam reset so user can retake
    if (status === "approved") {
      await d.insert(schema.examResets).values({
        id: genId(),
        userId: req.userId,
        testId: req.testId,
        resetBy: reviewedBy || "admin",
        resetAt: now(),
      });
    }

    return c.json({ success: true });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});


export default app;

