export type Classification = {
  category:
    | 'Network'
    | 'Hardware'
    | 'Software'
    | 'Account & Access'
    | 'Security'
    | 'Other';
  priority: 'Low' | 'Medium' | 'High';
  assignedTeam: string;
  reason: string;
  suggestion: string;
};

const categories: Classification['category'][] = [
  'Network',
  'Hardware',
  'Software',
  'Account & Access',
  'Security',
  'Other',
];

const priorities: Classification['priority'][] = [
  'Low',
  'Medium',
  'High',
];

export async function classifyTicket(
  title: string,
  description: string
): Promise<Classification> {
  const baseUrl =
    process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';

  const model = process.env.OLLAMA_MODEL || 'qwen2.5:3b';

  const response = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      stream: false,
      format: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            enum: categories,
          },
          priority: {
            type: 'string',
            enum: priorities,
          },
          assignedTeam: {
            type: 'string',
          },
          reason: {
            type: 'string',
          },
          suggestion: {
            type: 'string',
          },
        },
        required: [
          'category',
          'priority',
          'assignedTeam',
          'reason',
          'suggestion',
        ],
      },
      messages: [
        {
          role: 'system',
          content: `
Bạn là chuyên viên IT Helpdesk.
Phân tích ticket và chỉ trả về JSON theo cấu trúc được yêu cầu.

Quy tắc phân loại:
- Network: Wi-Fi, Internet, mạng, DNS, VPN, kết nối mạng.
- Hardware: máy tính, bàn phím, chuột, màn hình, máy in hoặc thiết bị vật lý.
- Software: ứng dụng, lỗi phần mềm, cài đặt hoặc cập nhật phần mềm.
- Account & Access: đăng nhập, tài khoản, mật khẩu, quyền truy cập.
- Security: phishing, tài khoản bị xâm nhập, mã độc hoặc nguy cơ bảo mật.
- Other: các vấn đề không phù hợp nhóm trên.

Mức ưu tiên:
- High: nhiều người bị ảnh hưởng, công việc quan trọng bị dừng,
  có dấu hiệu tấn công hoặc nguy cơ mất dữ liệu.
- Medium: sự cố ảnh hưởng đáng kể nhưng vẫn có cách làm việc tạm thời.
- Low: yêu cầu thông thường, câu hỏi hoặc sự cố ít ảnh hưởng.

Không tự bịa dữ kiện.
reason và suggestion phải viết bằng tiếng Việt, ngắn gọn.
Không yêu cầu người dùng cung cấp mật khẩu hoặc OTP.
Nếu chưa đủ thông tin, hãy nêu điều cần kiểm tra thêm.
          `.trim(),
        },
        {
          role: 'user',
          content: `Tiêu đề: ${title}\nMô tả: ${description}`,
        },
      ],
    }),
    signal: AbortSignal.timeout(45000),
  });

  if (!response.ok) {
    const detail = await response.text();
    console.error('Ollama API error:', response.status, detail);

    throw new Error(
      `Không gọi được Ollama (HTTP ${response.status}). ` +
        'Hãy kiểm tra Ollama và tên mô hình.'
    );
  }

  const result = await response.json();
  const content = result?.message?.content;

  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('Ollama không trả về kết quả phân loại.');
  }

  let classification: Classification;

  try {
    classification = JSON.parse(content);
  } catch {
    throw new Error('Ollama trả về dữ liệu JSON không hợp lệ.');
  }

  if (
    !categories.includes(classification.category) ||
    !priorities.includes(classification.priority) ||
    typeof classification.assignedTeam !== 'string' ||
    typeof classification.reason !== 'string' ||
    typeof classification.suggestion !== 'string'
  ) {
    throw new Error('Kết quả phân loại từ Ollama không đúng cấu trúc.');
  }

  return classification;
}

export function classifyTicketWithoutAI(
  title: string,
  description: string
): Classification {
  const text = `${title} ${description}`.toLocaleLowerCase('vi');

  let category: Classification['category'] = 'Other';
  let assignedTeam = 'IT General';
  let suggestion = 'Đội IT sẽ xem xét ticket và liên hệ để hỗ trợ.';

  if (/wifi|wi-fi|mạng|internet|vpn|dns|router|kết nối/.test(text)) {
    category = 'Network';
    assignedTeam = 'Network Team';
    suggestion = 'Kiểm tra kết nối mạng và thử khởi động lại thiết bị mạng nếu phù hợp.';
  } else if (/máy tính|laptop|bàn phím|chuột|màn hình|máy in|phần cứng/.test(text)) {
    category = 'Hardware';
    assignedTeam = 'Hardware Team';
    suggestion = 'Kiểm tra nguồn điện và kết nối thiết bị; không tự tháo thiết bị.';
  } else if (/phần mềm|ứng dụng|app|cài đặt|cập nhật|lỗi chương trình/.test(text)) {
    category = 'Software';
    assignedTeam = 'Software Team';
    suggestion = 'Ghi lại thông báo lỗi và thử mở lại ứng dụng trước khi đội IT kiểm tra.';
  } else if (/đăng nhập|mật khẩu|tài khoản|quyền truy cập|account/.test(text)) {
    category = 'Account & Access';
    assignedTeam = 'Account Support';
    suggestion = 'Dùng quy trình khôi phục tài khoản chính thức; không gửi mật khẩu hoặc OTP.';
  } else if (/phishing|mã độc|malware|virus|bị hack|bị xâm nhập|rò rỉ/.test(text)) {
    category = 'Security';
    assignedTeam = 'Security Team';
    suggestion = 'Ngừng tương tác với nội dung đáng ngờ và báo ngay cho đội IT bảo mật.';
  }

  const highRisk = category === 'Security' || /toàn công ty|nhiều người|khẩn cấp|dừng hoạt động/.test(text);

  return {
    category,
    priority: highRisk ? 'High' : 'Medium',
    assignedTeam,
    reason: 'AI chưa khả dụng; ticket được phân loại dự phòng theo từ khóa. Đội IT cần xác nhận lại.',
    suggestion,
  };
}

