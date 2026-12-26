import { after, NextResponse } from 'next/server';
import { classifyTicketWithoutAI } from '../../../lib/ticket-classification';
import { processTicket, slaDeadline } from '../../../lib/ticket-processing';
import { randomUUID } from 'node:crypto';
import connectDB, { isMongoConnectionError } from '../../../lib/mongodb';
import { getSessionUser } from '../../../lib/auth';
import Ticket from '../../../models/Ticket';

export const maxDuration = 90;

const PAGE_SIZE_OPTIONS = [10, 20, 50];
const VALID_STATUSES = ['Open', 'In Progress', 'Resolved'];

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function GET(request: Request) {
  const user = getSessionUser(request);
  if (!user) {
    return NextResponse.json({ success: false, error: 'Bạn cần đăng nhập.' }, { status: 401 });
  }

  try {
    await connectDB();

    const { searchParams } = new URL(request.url);
    const requestedPage = Math.max(1, Number.parseInt(searchParams.get('page') || '1', 10) || 1);
    const requestedLimit = Number.parseInt(searchParams.get('limit') || '10', 10) || 10;
    const limit = PAGE_SIZE_OPTIONS.includes(requestedLimit) ? requestedLimit : 10;
    const search = (searchParams.get('search') || '').trim().slice(0, 120);
    const status = searchParams.get('status') || 'All';
    const sortBy = searchParams.get('sort') || 'recent';
    const reportPeriod = searchParams.get('reportPeriod');
    const reportDays = reportPeriod === '7d' ? 7 : reportPeriod === '30d' ? 30 : 0;
    const accessFilter = user.role === 'admin' ? {} : { createdBy: user.id };
    const bangkokOffset = 7 * 60 * 60 * 1000;
    const bangkokTodayStart = new Date(Math.floor((Date.now() + bangkokOffset) / 86400000) * 86400000 - bangkokOffset);
    const bangkokNow = new Date(Date.now() + bangkokOffset);
    const twelveMonthsAgo = new Date(Date.UTC(bangkokNow.getUTCFullYear(), bangkokNow.getUTCMonth() - 11, 1) - bangkokOffset);
    const reportFilter = reportDays
      ? { ...accessFilter, createdAt: { $gte: new Date(bangkokTodayStart.getTime() - (reportDays - 1) * 86400000) } }
      : accessFilter;
    const trendFilter = reportDays ? reportFilter : { ...accessFilter, createdAt: { $gte: twelveMonthsAgo } };

    const filters: Record<string, unknown>[] = [];
    if (VALID_STATUSES.includes(status)) filters.push({ status });
    if (search) {
      const pattern = new RegExp(escapeRegex(search), 'i');
      filters.push({
        $or: [
          { ticketId: pattern },
          { title: pattern },
          { description: pattern },
          { category: pattern },
          { assignedTeam: pattern },
        ],
      });
    }
    if (user.role !== 'admin') filters.push(accessFilter);
    const query = filters.length ? { $and: filters } : accessFilter;

    const [total, reportTotal, open, inProgress, resolved, urgent, overdue, dueSoon, categories, priorities, trend] = await Promise.all([
      Ticket.countDocuments(query),
      Ticket.countDocuments(reportFilter),
      Ticket.countDocuments({ ...reportFilter, status: 'Open' }),
      Ticket.countDocuments({ ...reportFilter, status: 'In Progress' }),
      Ticket.countDocuments({ ...reportFilter, status: 'Resolved' }),
      Ticket.countDocuments({ ...reportFilter, priority: { $in: ['Critical', 'High'] }, status: { $ne: 'Resolved' } }),
      Ticket.countDocuments({ ...accessFilter, status: { $ne: 'Resolved' }, slaDueAt: { $lt: new Date() } }),
      Ticket.countDocuments({ ...accessFilter, status: { $ne: 'Resolved' }, slaDueAt: { $gte: new Date(), $lte: new Date(Date.now() + 3600000) } }),
      Ticket.aggregate([
        { $match: reportFilter },
        { $group: { _id: '$category', count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
      ]),
      Ticket.aggregate([
        { $match: reportFilter },
        { $group: { _id: '$priority', count: { $sum: 1 } } },
      ]),
      Ticket.aggregate([
        { $match: trendFilter },
        {
          $group: {
            _id: {
              $dateToString: {
                format: reportDays ? '%Y-%m-%d' : '%Y-%m',
                date: '$createdAt',
                timezone: 'Asia/Bangkok',
              },
            },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: reportDays ? (1 as const) : (-1 as const) } },
        ...(reportDays ? [] : [{ $limit: 12 }]),
        ...(!reportDays ? [{ $sort: { _id: 1 as const } }] : []),
      ]),
    ]);

    const totalPages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(requestedPage, totalPages);
    const skip = (page - 1) * limit;

    const sort: Record<string, 1 | -1> = sortBy === 'oldest'
      ? { createdAt: 1 as const }
      : sortBy === 'updated'
        ? { updatedAt: -1 as const, createdAt: -1 as const }
        : { createdAt: -1 as const };

    const listQuery = sortBy === 'priority'
      ? Ticket.aggregate([
          { $match: query },
          {
            $addFields: {
              __priorityOrder: {
                $switch: {
                  branches: [
                    { case: { $eq: ['$priority', 'Critical'] }, then: 0 },
                    { case: { $eq: ['$priority', 'High'] }, then: 1 },
                    { case: { $eq: ['$priority', 'Medium'] }, then: 2 },
                    { case: { $eq: ['$priority', 'Low'] }, then: 3 },
                  ],
                  default: 4,
                },
              },
            },
          },
          { $sort: { __priorityOrder: 1, createdAt: -1 } },
          { $skip: skip },
          { $limit: limit },
          { $project: { __priorityOrder: 0 } },
        ])
      : Ticket.find(query).sort(sort).skip(skip).limit(limit).lean();

    const [tickets, priorityTickets] = await Promise.all([
      listQuery,
      Ticket.aggregate([
        { $match: accessFilter },
        {
          $addFields: {
            __priorityOrder: {
              $switch: {
                branches: [
                  { case: { $eq: ['$priority', 'Critical'] }, then: 0 },
                  { case: { $eq: ['$priority', 'High'] }, then: 1 },
                  { case: { $eq: ['$priority', 'Medium'] }, then: 2 },
                  { case: { $eq: ['$priority', 'Low'] }, then: 3 },
                ],
                default: 4,
              },
            },
          },
        },
        { $sort: { __priorityOrder: 1, createdAt: -1 } },
        { $limit: 4 },
        { $project: { __priorityOrder: 0 } },
      ]),
    ]);

    return NextResponse.json(
      {
        success: true,
        data: tickets,
        priorityTickets,
        meta: {
          page,
          limit,
          total,
          totalPages,
          summary: { total: reportTotal, open, inProgress, resolved, urgent, overdue, dueSoon, categories, priorities, trend },
        },
      },
      { status: 200 }
    );
  } catch (error: unknown) {
    const unavailable = isMongoConnectionError(error);
    console.error('Lỗi tải ticket:', error);

    return NextResponse.json(
      {
        success: false,
        error: unavailable
          ? 'Không thể kết nối cơ sở dữ liệu. Hãy kiểm tra MongoDB Atlas, allowlist IP và kết nối mạng.'
          : 'Không thể tải ticket. Hãy thử lại sau.',
      },
      { status: unavailable ? 503 : 500 }
    );
  }
}

export async function POST(request: Request) {
  const user = getSessionUser(request);
  if (!user) {
    return NextResponse.json({ success: false, error: 'Bạn cần đăng nhập.' }, { status: 401 });
  }

  try {
    const body = await request.json();

    const title =
      typeof body.title === 'string' ? body.title.trim() : '';

    const description =
      typeof body.description === 'string'
        ? body.description.trim()
        : '';

    if (!title || !description) {
      return NextResponse.json(
        {
          success: false,
          error: 'Tiêu đề và mô tả không được để trống.',
        },
        { status: 400 }
      );
    }

    if (title.length > 200 || description.length > 10000) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Tiêu đề tối đa 200 ký tự và mô tả tối đa 10.000 ký tự.',
        },
        { status: 400 }
      );
    }

    const classification = classifyTicketWithoutAI(title, description);
    await connectDB();
    const ticketId = `TCK-${randomUUID()}`;
    const newTicket = await Ticket.create({
      ticketId, title, description,
      category: classification.category,
      priority: classification.priority,
      assignedTeam: classification.assignedTeam,
      aiReason: 'Đang chờ phân tích AI.',
      aiSuggestion: classification.suggestion,
      status: 'Open', createdBy: user.id, updatedAt: new Date(),
      classificationState: 'pending',
      slaDueAt: slaDeadline(classification.priority, new Date()),
      history: [{ action: 'created', actor: user.email, at: new Date() }],
      webhookState: process.env.N8N_WEBHOOK_URL ? 'pending' : 'disabled',
    });
    after(() => processTicket(ticketId));

    return NextResponse.json(
      {
        success: true,
        message: 'Đã tạo ticket. AI sẽ phân tích trong nền.',
        classificationMode: 'pending',
        data: newTicket,
      },
      { status: 201 }
    );
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : 'Tạo ticket thất bại.';
    const databaseUnavailable = isMongoConnectionError(error);

    console.error('Lỗi tạo ticket:', message);

    const status =
      databaseUnavailable ||
      message.includes('Ollama') ||
      message.includes('fetch failed') ||
      message.includes('ECONNREFUSED')
        ? 503
        : 500;

    return NextResponse.json(
      {
        success: false,
        error: databaseUnavailable
          ? 'Không thể kết nối cơ sở dữ liệu. Hãy kiểm tra MongoDB Atlas, allowlist IP và kết nối mạng.'
          : message,
      },
      { status }
    );
  }
}
