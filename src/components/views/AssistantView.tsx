import React, { useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { apiRequest } from '../../api/client';
import type { NavSection } from '../../types/aquora';
import { EmptyWorkspaceState } from '../ui/SharedPrimitives';

interface AssistantMsg {
  id?: number;
  role: 'user' | 'assistant';
  content: string;
  mode: string;
}

const SUGGESTED_QUESTIONS = [
  'Which locality has the highest forecasted demand?',
  'Which ward may face a shortage?',
  'Which forecasting model performed best?',
  'Why is demand increasing?',
  'What happens if available supply decreases by 10%?',
  'Which locality should be prioritised?',
  'What are the limitations of this forecast?',
];

export const AssistantView: React.FC<{
  activeDatasetId: number | null;
  onNavigate: (sec: NavSection) => void;
}> = ({ activeDatasetId, onNavigate }) => {
  const [messages, setMessages] = useState<AssistantMsg[]>([]);
  const [question, setQuestion] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!activeDatasetId) return;
    apiRequest<{ messages: AssistantMsg[] }>('/assistant/messages')
      .then((res) => setMessages(res.messages ?? []))
      .catch(() => {});
  }, [activeDatasetId]);

  if (!activeDatasetId) {
    return (
      <EmptyWorkspaceState
        title="No Dataset Selected"
        description="Upload or activate a dataset in Data Center so the assistant can query your actual analytical results."
        actionLabel="Open Data Center"
        onAction={() => onNavigate('data-center')}
      />
    );
  }

  const sendQuery = async (text: string) => {
    const q = text.trim();
    if (!q || sending) return;
    setError(null);
    setMessages((prev) => [...prev, { role: 'user', content: q, mode: 'user' }]);
    setQuestion('');
    setSending(true);
    try {
      const res = await apiRequest<{ answer: string; mode: string }>('/assistant/query', {
        method: 'POST',
        body: { question: q },
      });
      setMessages((prev) => [...prev, { role: 'assistant', content: res.answer, mode: res.mode }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Assistant query failed.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
      <div className="lg:col-span-3 bg-white border border-slate-200 rounded-xl flex flex-col h-[640px]">
        <div className="px-6 py-4 border-b border-slate-200">
          <h1 className="font-display text-base font-semibold text-slate-900">Data-Grounded Decision Support Assistant</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Queries your active dataset, quality audit, forecast evaluations, shortage assessments, and LP optimization results directly.
          </p>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {messages.length === 0 ? (
            <div className="text-sm text-slate-500 py-8 text-center">
              Ask an analytical question below or select a suggested operator query on the right.
            </div>
          ) : (
            messages.map((m, idx) => (
              <div
                key={idx}
                className={`p-4 rounded-xl text-sm max-w-3xl ${
                  m.role === 'user'
                    ? 'bg-[#0B192C] text-white ml-auto'
                    : 'bg-slate-50 border border-slate-200 text-slate-800'
                }`}
              >
                <p className="text-[11px] opacity-70 mb-1">
                  {m.role === 'user' ? 'Operator' : `AQUORA Grounded Engine (${m.mode})`}
                </p>
                <div className="whitespace-pre-wrap leading-relaxed">
                  {m.content.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
                    part.startsWith('**') && part.endsWith('**') ? (
                      <strong key={i} className="font-semibold">
                        {part.slice(2, -2)}
                      </strong>
                    ) : (
                      <React.Fragment key={i}>{part}</React.Fragment>
                    )
                  )}
                </div>
              </div>
            ))
          )}
          {error && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">{error}</div>}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendQuery(question);
          }}
          className="p-4 border-t border-slate-200 flex items-center gap-3"
        >
          <input
            type="text"
            aria-label="Ask AQUORA assistant"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about locality shortages, best model metrics, or supply-drop impacts..."
            className="flex-1 px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
          />
          <button
            type="submit"
            disabled={sending || !question.trim()}
            className="px-4 py-2.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-2 disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{sending ? 'Querying...' : 'Ask'}</span>
          </button>
        </form>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">Suggested Queries</h2>
        <div className="space-y-2">
          {SUGGESTED_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => sendQuery(q)}
              disabled={sending}
              className="w-full text-left p-2.5 rounded-lg border border-slate-200 text-xs text-slate-700 hover:bg-slate-50 hover:border-sky-300 transition-colors"
            >
              {q}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
