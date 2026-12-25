import mongoose, { Schema, Document } from 'mongoose';

export interface ITicket extends Document {
  ticketId: string;
  title: string;
  description: string;
  category: string;
  priority: string;
  assignedTeam: string;
  aiReason: string;
  aiSuggestion: string;
  status: string;
  createdBy?: string;
  createdAt: Date;
  updatedAt?: Date;
  classificationState?: 'pending' | 'complete' | 'fallback';
  webhookState?: 'disabled' | 'pending' | 'delivered' | 'failed';
  webhookAttempts?: number;
  assignedTo?: string;
  slaDueAt?: Date;
  history?: { action: string; actor: string; at: Date; detail?: string }[];
}

const TicketSchema: Schema = new Schema({
  ticketId: { type: String, required: true, unique: true },
  title: { type: String, required: true },
  description: { type: String, required: true },
  category: { type: String, default: 'Unassigned' },
  priority: { type: String, enum: ['Critical', 'High', 'Medium', 'Low'], default: 'Medium' },
  assignedTeam: { type: String, default: 'IT General' },
  aiReason: { type: String, default: '' },
  aiSuggestion: { type: String, default: '' },
  status: { type: String, enum: ['Open', 'In Progress', 'Resolved'], default: 'Open' },
  createdBy: { type: String, index: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date },
  classificationState: { type: String, enum: ['pending', 'complete', 'fallback'], default: 'fallback' },
  webhookState: { type: String, enum: ['disabled', 'pending', 'delivered', 'failed'], default: 'disabled' },
  webhookAttempts: { type: Number, default: 0 },
  assignedTo: { type: String, maxlength: 120, default: '' },
  slaDueAt: { type: Date, index: true },
  history: { type: [{ _id: false, action: String, actor: String, at: Date, detail: String }], default: [] },
});

export default mongoose.models.Ticket || mongoose.model<ITicket>('Ticket', TicketSchema);
