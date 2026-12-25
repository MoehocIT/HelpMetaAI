import { NextResponse } from "next/server";
import connectDB, { isMongoConnectionError } from "../../../../lib/mongodb";
import { getSessionUser } from "../../../../lib/auth";
import Ticket, { type ITicket } from "../../../../models/Ticket";
import User from "../../../../models/User";
import { sendTicketStatusEmail, type StatusEmailResult } from "../../../../lib/status-email";

export const maxDuration = 30;

// Những trạng thái hợp lệ của ticket
const ALLOWED_STATUSES = ["Open", "In Progress", "Resolved"] as const;

type TicketStatus = (typeof ALLOWED_STATUSES)[number];

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = getSessionUser(request);
  if (!user) {
    return NextResponse.json(
      { success: false, error: "Bạn cần đăng nhập." },
      { status: 401 }
    );
  }
  if (user.role !== "admin") {
    return NextResponse.json(
      { success: false, error: "Chỉ quản trị viên được cập nhật ticket." },
      { status: 403 }
    );
  }

  try {
    // 1. Kết nối MongoDB
    await connectDB();

    // 2. Lấy ID ticket từ URL
    const { id } = await params;

    if (!id || !id.trim()) {
      return NextResponse.json(
        {
          success: false,
          error: "Ticket ID không hợp lệ.",
        },
        { status: 400 }
      );
    }

    // 3. Đọc dữ liệu yêu cầu
    let body: Record<string, unknown>;

    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: "Dữ liệu gửi lên không phải JSON hợp lệ.",
        },
        { status: 400 }
      );
    }

    // 4. Chỉ cho phép cập nhật những trường được chỉ định
    const updateData: Record<string, unknown> = {};

    if (Object.prototype.hasOwnProperty.call(body, "assignedTo")) {
      if (typeof body.assignedTo !== "string" || body.assignedTo.trim().length > 120) {
        return NextResponse.json({ success: false, error: "Người phụ trách không hợp lệ." }, { status: 400 });
      }
      updateData.assignedTo = body.assignedTo.trim();
    }

    if (Object.prototype.hasOwnProperty.call(body, "status")) {
      const status = body.status;

      if (
        typeof status !== "string" ||
        !ALLOWED_STATUSES.includes(status as TicketStatus)
      ) {
        return NextResponse.json(
          {
            success: false,
            error:
              "Trạng thái không hợp lệ. Chỉ chấp nhận Open, In Progress hoặc Resolved.",
          },
          { status: 400 }
        );
      }

      updateData.status = status;
    }

    // Cho phép cập nhật tiêu đề và mô tả nếu giao diện cần chỉnh sửa ticket.
    if (Object.prototype.hasOwnProperty.call(body, "title")) {
      if (
        typeof body.title !== "string" ||
        !body.title.trim() ||
        body.title.trim().length > 200
      ) {
        return NextResponse.json(
          {
            success: false,
            error: "Tiêu đề không hợp lệ hoặc vượt quá 200 ký tự.",
          },
          { status: 400 }
        );
      }

      updateData.title = body.title.trim();
    }

    if (Object.prototype.hasOwnProperty.call(body, "description")) {
      if (
        typeof body.description !== "string" ||
        body.description.length > 10000
      ) {
        return NextResponse.json(
          {
            success: false,
            error: "Mô tả không hợp lệ hoặc vượt quá 10.000 ký tự.",
          },
          { status: 400 }
        );
      }

      updateData.description = body.description.trim();
    }

    // Không cho phép gửi request rỗng hoặc cập nhật trường không được hỗ trợ.
    if (Object.keys(updateData).length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: "Không có trường hợp lệ để cập nhật.",
        },
        { status: 400 }
      );
    }

    // 5. Cập nhật thời gian
    updateData.updatedAt = new Date();

    // 6. Compare-and-swap trạng thái để tránh gửi email trùng khi PATCH đồng thời.
    // Chỉ gửi thông báo cho lần cập nhật thật sự thay đổi trạng thái đã lưu.
    let updatedTicket: ITicket | null = null;
    let previousStatus: string | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await Ticket.findOne({ ticketId: id }).select("status").lean() as { status?: string } | null;
      if (!current) {
        return NextResponse.json(
          { success: false, error: "Không tìm thấy ticket." },
          { status: 404 }
        );
      }
      previousStatus = current.status ?? "Open";
      const filter = updateData.status === undefined
        ? { ticketId: id }
        : { ticketId: id, status: current.status ?? { $exists: false } };

      updatedTicket = await Ticket.findOneAndUpdate(
        filter,
        {
          $set: updateData,
          $push: { history: {
            action: "updated", actor: user.email, at: new Date(),
            detail: Object.entries(updateData).filter(([key]) => key !== "updatedAt")
              .map(([key, value]) => `${key}: ${value}`).join(", "),
          } },
        },
        { new: true, runValidators: true }
      );

      if (updatedTicket) break;
    }

    if (!updatedTicket) {
      return NextResponse.json(
        { success: false, error: "Ticket vừa thay đổi. Vui lòng tải lại và thử lại." },
        { status: 409 }
      );
    }

    // 7. Gửi mail sau khi MongoDB đã lưu trạng thái thành công.
    let emailNotification: StatusEmailResult = "unchanged";
    if (updateData.status !== undefined && previousStatus !== updatedTicket.status) {
      emailNotification = await sendTicketStatusEmail({
        ticketId: updatedTicket.ticketId,
        title: updatedTicket.title,
        createdBy: updatedTicket.createdBy,
        previousStatus: previousStatus ?? "Open",
        status: updatedTicket.status,
        changedAt: updatedTicket.updatedAt ?? new Date(),
      }, async (id) => {
        const reporter = await User.findById(id).select("email");
        return reporter ? { email: reporter.email } : null;
      });

      const notificationHistory = {
        action: `status_email_${emailNotification}`,
        actor: "System",
        at: new Date(),
        detail: `${previousStatus} → ${updatedTicket.status}`,
      };
      try {
        await Ticket.updateOne({ ticketId: id }, { $push: { history: notificationHistory } });
        updatedTicket.history?.push(notificationHistory);
      } catch {
        // A failed audit write must not undo the already persisted status change.
        console.warn("Could not record ticket status email result.");
      }
    }

    // 8. Trả dữ liệu mới nhất về frontend
    return NextResponse.json(
      {
        success: true,
        message: "Cập nhật ticket thành công.",
        emailNotification,
        data: updatedTicket,
      },
      { status: 200 }
    );
  } catch (error: unknown) {
    console.error("PATCH /api/tickets/[id] error:", error);
    const unavailable = isMongoConnectionError(error);

    return NextResponse.json(
      {
        success: false,
        error: unavailable
          ? "Không thể kết nối cơ sở dữ liệu. Hãy kiểm tra MongoDB Atlas, allowlist IP và kết nối mạng."
          : "Không thể cập nhật ticket. Hãy thử lại sau.",
      },
      { status: unavailable ? 503 : 500 }
    );
  }
}
