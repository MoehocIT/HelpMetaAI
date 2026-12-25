import Ticket from '../models/Ticket';
import connectDB from './mongodb';
import { classifyTicket } from './ticket-classification';

export function slaDeadline(priority: string, createdAt: Date) {
  const hours: Record<string, number> = { Critical: 1, High: 4, Medium: 24, Low: 72 };
  return new Date(createdAt.getTime() + (hours[priority] ?? 24) * 3600000);
}

export async function processTicket(ticketId: string) {
  await connectDB();
  const ticket = await Ticket.findOne({ ticketId });
  if (!ticket) return;
  if (ticket.classificationState === 'pending') {
    try {
      const result = await classifyTicket(ticket.title, ticket.description);
      await Ticket.updateOne({ ticketId, classificationState: 'pending' }, {
        $set: {
          category: result.category, priority: result.priority, assignedTeam: result.assignedTeam,
          aiReason: result.reason, aiSuggestion: result.suggestion, classificationState: 'complete',
          slaDueAt: slaDeadline(result.priority, ticket.createdAt), updatedAt: new Date(),
        },
        $push: { history: { action: 'classified', actor: 'AI', at: new Date() } },
      });
    } catch (error) {
      console.warn('Ticket AI classification unavailable', error);
      await Ticket.updateOne({ ticketId, classificationState: 'pending' }, {
        $set: { classificationState: 'fallback', aiReason: 'Phân loại dự phòng theo từ khóa.', slaDueAt: slaDeadline(ticket.priority, ticket.createdAt), updatedAt: new Date() },
        $push: { history: { action: 'classification_fallback', actor: 'System', at: new Date() } },
      });
    }
  }
  const url = process.env.N8N_WEBHOOK_URL;
  if (!url) return;
  const current = await Ticket.findOne({ ticketId }).lean();
  if (!current || current.webhookState === 'delivered' || current.webhookState === 'disabled') return;
  for (let attempt = 0; attempt < 3; attempt++) {
    await Ticket.updateOne({ ticketId }, { $inc: { webhookAttempts: 1 } });
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticketId: current.ticketId, title: current.title, description: current.description,
          category: current.category, priority: current.priority, assignedTeam: current.assignedTeam,
          assignedTo: current.assignedTo, aiReason: current.aiReason, aiSuggestion: current.aiSuggestion,
          status: current.status, createdAt: current.createdAt, slaDueAt: current.slaDueAt,
        }), signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error(`n8n HTTP ${response.status}`);
      await Ticket.updateOne({ ticketId }, { $set: { webhookState: 'delivered' } });
      return;
    } catch (error) {
      console.warn('n8n delivery failed', error);
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
  await Ticket.updateOne({ ticketId }, { $set: { webhookState: 'failed' } });
}
