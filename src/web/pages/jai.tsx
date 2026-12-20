import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { useStore } from "../store/useStore";
import { api } from "../lib/api";
import { Sparkles, Send, Trash2, Bot, User, Loader2 } from "lucide-react";

type Message = { role: "user" | "model"; text: string };

export default function JAIPage() {
  const { lang, theme } = useStore();
  const [messages, setMessages] = useState<Message[]>(() => { try { const saved = JSON.parse(localStorage.getItem("jtest-jai-history-v1") || "[]"); return Array.isArray(saved) ? saved.filter((m: any) => m && ["user", "model"].includes(m.role) && typeof m.text === "string").slice(-30) : []; } catch { return []; } });
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { try { localStorage.setItem("jtest-jai-history-v1", JSON.stringify(messages.slice(-30))); } catch { /* storage may be unavailable */ } }, [messages]);

  const copy = {
    ru: { subtitle: "Учебный помощник на базе Gemini", welcome: "Чем помочь?", intro: "Задавай вопросы по предметам, проси объяснить тему или разобрать ошибку.", placeholder: "Напиши вопрос...", send: "Отправить", clear: "Очистить диалог", busy: "J AI отвечает...", unavailable: "Ответ не получен." },
    tj: { subtitle: "Ёрдамчии омӯзишӣ дар асоси Gemini", welcome: "Чӣ кӯмак кунам?", intro: "Дар бораи фанҳо савол деҳ, мавзӯъро шарҳ деҳ ё хатогиро таҳлил кун.", placeholder: "Саволро навис...", send: "Фиристодан", clear: "Пок кардани гуфтугӯ", busy: "J AI ҷавоб медиҳад...", unavailable: "Ҷавоб гирифта нашуд." },
    en: { subtitle: "Gemini-powered study assistant", welcome: "How can I help?", intro: "Ask about a subject, request an explanation, or review a mistake.", placeholder: "Type your question...", send: "Send", clear: "Clear chat", busy: "J AI is thinking...", unavailable: "No answer received." },
  }[lang] || { subtitle: "Gemini-powered study assistant", welcome: "How can I help?", intro: "Ask about a subject, request an explanation, or review a mistake.", placeholder: "Type your question...", send: "Send", clear: "Clear chat", busy: "J AI is thinking...", unavailable: "No answer received." };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = input.trim();
    if (!text || loading) return;
    if (text.length > 2000) { setError(lang === "ru" ? "Максимум 2000 символов." : "Maximum 2000 characters."); return; }
    const next: Message[] = [...messages, { role: "user", text }];
    setMessages(next);
    setInput("");
    setError("");
    setLoading(true);
    try {
      const response: any = await api.chatWithAI(next.slice(-10));
      if (response?.answer) setMessages([...next, { role: "model", text: response.answer }]);
      else setError(response?.error || copy.unavailable);
    } catch {
      setError(lang === "ru" ? "Ошибка соединения. Попробуй ещё раз." : "Connection error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div data-theme={theme} className="max-w-3xl mx-auto flex flex-col" style={{ minHeight: "calc(100dvh - 116px)" }}>
      <header className="flex items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl flex items-center justify-center" style={{ background: "var(--primary)18", color: "var(--primary)" }}><Sparkles size={23} /></div>
          <div><h1 className="text-xl font-black">J AI</h1><p className="text-xs" style={{ color: "var(--muted-foreground)" }}>{copy.subtitle}</p></div>
        </div>
        {messages.length > 0 && <button type="button" onClick={() => { setMessages([]); setError(""); }} className="p-2 rounded-xl" style={{ background: "var(--secondary)", color: "var(--muted-foreground)" }} aria-label={copy.clear} title={copy.clear}><Trash2 size={17} /></button>}
      </header>

      <section className="flex-1 space-y-3 pb-4" aria-live="polite">
        {messages.length === 0 && <div className="rounded-2xl p-6 text-center mt-10" style={{ background: "var(--card)", border: "1px solid var(--border)" }}>
          <Sparkles size={32} className="mx-auto mb-3" style={{ color: "var(--primary)" }} />
          <h2 className="font-bold text-lg mb-2">{copy.welcome}</h2>
          <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>{copy.intro}</p>
        </div>}
        {messages.map((message, index) => <div key={index} className={`flex gap-2 ${message.role === "user" ? "justify-end" : "justify-start"}`}>
          {message.role === "model" && <div className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0" style={{ background: "var(--primary)18", color: "var(--primary)" }}><Bot size={17} /></div>}
          <div className="max-w-[86%] rounded-2xl px-4 py-3 text-sm whitespace-pre-wrap break-words" style={{ background: message.role === "user" ? "var(--primary)" : "var(--card)", color: message.role === "user" ? "var(--primary-foreground)" : "var(--foreground)", border: message.role === "model" ? "1px solid var(--border)" : "none" }}>{message.text}</div>
          {message.role === "user" && <div className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0" style={{ background: "var(--secondary)", color: "var(--muted-foreground)" }}><User size={17} /></div>}
        </div>)}
        {loading && <div className="flex items-center gap-2 text-sm px-2" style={{ color: "var(--muted-foreground)" }}><Loader2 size={16} className="animate-spin" />{copy.busy}</div>}
      </section>

      {error && <p role="alert" className="text-sm mb-2" style={{ color: "var(--destructive)" }}>{error}</p>}
      <form onSubmit={submit} className="sticky bottom-20 rounded-2xl p-2 flex items-end gap-2" style={{ background: "var(--card)", border: "1px solid var(--border)", boxShadow: "0 8px 30px rgba(0,0,0,.08)" }}>
        <textarea value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submit(e as any); } }} rows={2} maxLength={2000} placeholder={copy.placeholder} disabled={loading} className="flex-1 resize-none bg-transparent outline-none text-sm p-2" style={{ color: "var(--foreground)" }} />
        <button type="submit" disabled={loading || !input.trim()} aria-label={copy.send} className="w-10 h-10 rounded-xl flex items-center justify-center disabled:opacity-40" style={{ background: "var(--primary)", color: "var(--primary-foreground)" }}><Send size={17} /></button>
      </form>
      <p className="text-[10px] text-center mt-2" style={{ color: "var(--muted-foreground)" }}>Gemini · J-Test. {lang === "ru" ? "Ответы ИИ могут содержать ошибки — проверяй важные сведения." : lang === "tj" ? "Ҷавобҳои зеҳни сунъӣ метавонанд хато дошта бошанд." : "AI responses may be inaccurate; verify important information."}</p>
    </div>
  );
}
