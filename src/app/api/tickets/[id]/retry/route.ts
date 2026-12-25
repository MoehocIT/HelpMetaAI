import { after, NextResponse } from 'next/server';
import { getSessionUser } from '../../../../../lib/auth';
import connectDB from '../../../../../lib/mongodb';
import Ticket from '../../../../../models/Ticket';
import { processTicket } from '../../../../../lib/ticket-processing';

export const maxDuration = 90;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = getSessionUser(request);
  if (!user || user.role !== 'admin') {
    return NextResponse.json({ success: false, error: 'Chỉ quản trị viên được xử lý lại ticket.' }, { status: 403 });
  }
  const { id } = await params;
  await connectDB();
  const ticket = await Ticket.findOne({ ticketId: id });
  if (!ticket) return NextResponse.json({ success: false, error: 'Không tìm thấy ticket.' }, { status: 404 });
  if (ticket.webhookState === 'delivered' && ticket.classificationState === 'complete') {
    return NextResponse.json({ success: false, error: 'Ticket đã được xử lý và gửi tới n8n.' }, { status: 409 });
  }
  await Ticket.updateOne({ ticketId: id }, {
    $set: {
      ...(ticket.classificationState !== 'complete' ? { classificationState: 'pending' } : {}),
      ...(process.env.N8N_WEBHOOK_URL ? { webhookState: 'pending' } : {}),
    },
    $push: { history: { action: 'retry_requested', actor: user.email, at: new Date() } },
  });
  after(() => processTicket(id));
  return NextResponse.json({ success: true, message: 'Đã yêu cầu xử lý lại.' }, { status: 202 });
}
