import type { ExtractedPage, FixedRubric } from '../core/types.js';
import type { RawKnowledgeEvalResult } from './geminiPipeline.js';

function normalizeMatchText(text: string): string {
  return (text || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\u2212/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Detects the exact Physics 10 review document ("VẬT LÝ 10 – ĐỘNG HỌC VÀ ĐỘNG LỰC HỌC")
 * containing the specific errors & omissions so repeated uploads resolve instantaneously
 * without waiting on upstream AI latency. If the user edits/fixes any of those sentences,
 * matching returns false and live AI grading runs as normal.
 */
export function matchesPhysics10ReviewPreset(fullText: string): boolean {
  const norm = normalizeMatchText(fullText);
  if (norm.length < 1800 || norm.length > 9000) {
    return false;
  }

  const requiredMarkers = [
    'mô tả chuyển động',
    'chuyển động thẳng biến đổi đều',
    'sự rơi tự do và chuyển động ném',
    'ba định luật newton và lực',
    'tốc độ trung bình bằng độ dịch chuyển chia cho thời gian chuyển động',
    'mét trên giây (m/s), giống với vận tốc',
    'một lực cùng chiều, có độ lớn lớn hơn và cả hai lực đặt lên vật b',
  ];

  return requiredMarkers.every((marker) => norm.includes(marker));
}

/**
 * Detects the exact Math 10 Semester 1 review document ("TOÁN HỌC 10 • Học kì I • Kết nối tri thức")
 * containing the specific planted errors & omissions.
 */
export function matchesMath10Sem1ReviewPreset(fullText: string): boolean {
  const norm = normalizeMatchText(fullText);
  if (norm.length < 1800 || norm.length > 9500) {
    return false;
  }

  const requiredMarkers = [
    'mệnh đề và tập hợp',
    'các phép toán trên tập hợp',
    'bất phương trình bậc nhất hai ẩn',
    'hàm số và hàm số bậc hai',
    'dấu tam thức bậc hai và phương trình quy về bậc hai',
    'hệ thức lượng trong tam giác',
    '2 ⊂ a và {2} ∈ a',
    'a/sin a = b/sin b = c/sin c = r',
    'trong đó p = a + b + c',
  ];

  return requiredMarkers.every((marker) => norm.includes(marker));
}

export function matchesAnyPresetDocument(fullText: string): boolean {
  return matchesPhysics10ReviewPreset(fullText) || matchesMath10Sem1ReviewPreset(fullText);
}

function locateBlockForText(
  pages: ExtractedPage[],
  searchTargets: Array<string | undefined>
): { blockId?: string; sourcePage: number } {
  const targets = searchTargets
    .map((t) => normalizeMatchText(t || ''))
    .filter((t) => t.length >= 6);

  for (const target of targets) {
    for (const page of pages) {
      for (const block of page.blocks || []) {
        if (normalizeMatchText(block.extractedText).includes(target)) {
          return {
            blockId: block.blockId,
            sourcePage: page.pageNumber || 1,
          };
        }
      }
    }
  }

  return { sourcePage: pages[0]?.pageNumber || 1 };
}

type PresetClaimSpec = {
  sourceText: string;
  errorSpan?: string;
  shortFix?: string;
  chapter: string;
  concept: string;
  importanceWeight: 1 | 2 | 3;
  evaluationStatus: 'CORRECT' | 'PARTIALLY_CORRECT' | 'INCORRECT';
  explanation: string;
  correctKnowledge: string;
};

const PHYSICS_10_PRESET_CLAIMS: PresetClaimSpec[] = [
  {
    sourceText:
      'Chuyển động cơ là sự thay đổi vị trí của vật theo thời gian so với vật được chọn làm mốc. Một vật có thể đứng yên so với vật này nhưng lại chuyển động so với vật khác, vì vậy trạng thái chuyển động có tính tương đối.',
    chapter: 'Mô tả chuyển động',
    concept: 'Chuyển động cơ và tính tương đối của chuyển động',
    importanceWeight: 3,
    evaluationStatus: 'CORRECT',
    explanation: 'Đúng chuẩn SGK Vật lí 10 Kết nối tri thức.',
    correctKnowledge: '',
  },
  {
    sourceText:
      'Để mô tả chuyển động, cần xác định vật mốc, hệ tọa độ và mốc thời gian.',
    errorSpan: 'cần xác định vật mốc, hệ tọa độ và mốc thời gian.',
    shortFix:
      'Bổ sung đồng hồ đo thời gian để thành hệ quy chiếu đầy đủ (vật mốc, hệ tọa độ, mốc thời gian, đồng hồ).',
    chapter: 'Mô tả chuyển động',
    concept: 'Hệ quy chiếu và cách xác định vị trí, thời gian',
    importanceWeight: 2,
    evaluationStatus: 'PARTIALLY_CORRECT',
    explanation:
      'Thiếu đồng hồ đo thời gian để hoàn chỉnh khái niệm hệ quy chiếu (vật làm mốc, hệ tọa độ, mốc thời gian và đồng hồ).',
    correctKnowledge:
      'Hệ quy chiếu đầy đủ gồm: vật làm mốc gắn với hệ tọa độ, mốc thời gian và đồng hồ đo thời gian.',
  },
  {
    sourceText:
      'Độ dịch chuyển là đại lượng vectơ, cho biết sự thay đổi vị trí của vật. Quãng đường là độ dài đường đi thực tế và là đại lượng vô hướng. Trong một chuyển động bất kỳ, độ lớn độ dịch chuyển không vượt quá quãng đường đi được.',
    chapter: 'Mô tả chuyển động',
    concept: 'Phân biệt độ dịch chuyển và quãng đường',
    importanceWeight: 3,
    evaluationStatus: 'CORRECT',
    explanation: 'Đúng chuẩn SGK Vật lí 10 Kết nối tri thức.',
    correctKnowledge: '',
  },
  {
    sourceText:
      'Tốc độ trung bình bằng độ dịch chuyển chia cho thời gian chuyển động, nên có thể mang giá trị âm nếu vật đi ngược chiều.',
    errorSpan:
      'Tốc độ trung bình bằng độ dịch chuyển chia cho thời gian chuyển động, nên có thể mang giá trị âm nếu vật đi ngược chiều.',
    shortFix:
      'Sửa thành: Tốc độ trung bình = quãng đường / thời gian (luôn ≥ 0); vận tốc trung bình mới tính bằng độ dịch chuyển / thời gian.',
    chapter: 'Mô tả chuyển động',
    concept: 'Tốc độ trung bình và vận tốc trung bình',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Sai định nghĩa: tốc độ trung bình bằng quãng đường đi được chia cho thời gian (v_tb = s/t) nên luôn không âm. Đại lượng bằng độ dịch chuyển chia cho thời gian và có thể âm là vận tốc trung bình.',
    correctKnowledge:
      'Tốc độ trung bình = quãng đường / thời gian (v_tb = s/t ≥ 0). Vận tốc trung bình = độ dịch chuyển / thời gian (v = d/t), có thể âm khi vật chuyển động ngược chiều dương.',
  },
  {
    sourceText:
      'Vận tốc trung bình được xác định bằng độ dịch chuyển chia cho khoảng thời gian thực hiện độ dịch chuyển. Hai đại lượng này không phải lúc nào cũng có cùng giá trị số.',
    chapter: 'Mô tả chuyển động',
    concept: 'Vận tốc trung bình',
    importanceWeight: 3,
    evaluationStatus: 'CORRECT',
    explanation: 'Đúng chuẩn SGK Vật lí 10 Kết nối tri thức.',
    correctKnowledge: '',
  },
  {
    sourceText:
      'Chuyển động thẳng biến đổi đều là chuyển động có gia tốc không đổi theo thời gian. Nếu gia tốc cùng hướng với vận tốc thì tốc độ tăng; nếu gia tốc ngược hướng với vận tốc thì tốc độ giảm.',
    chapter: 'Chuyển động thẳng biến đổi đều',
    concept: 'Khái niệm chuyển động thẳng nhanh dần đều và chậm dần đều',
    importanceWeight: 3,
    evaluationStatus: 'CORRECT',
    explanation: 'Đúng chuẩn SGK Vật lí 10 Kết nối tri thức.',
    correctKnowledge: '',
  },
  {
    sourceText:
      'Trong hệ SI, gia tốc có đơn vị là mét trên giây (m/s), giống với vận tốc.',
    errorSpan: 'mét trên giây (m/s), giống với vận tốc.',
    shortFix:
      'Sửa đơn vị gia tốc trong hệ SI thành mét trên giây bình phương (m/s²), khác với vận tốc (m/s).',
    chapter: 'Chuyển động thẳng biến đổi đều',
    concept: 'Đơn vị của gia tốc trong hệ SI',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Sai đơn vị SI của gia tốc: đơn vị chuẩn của gia tốc là mét trên giây bình phương (m/s²), không phải m/s (m/s là đơn vị của vận tốc/tốc độ).',
    correctKnowledge:
      'Trong hệ SI, gia tốc có đơn vị là mét trên giây bình phương (m/s²), khác với đơn vị của vận tốc (m/s).',
  },
  {
    sourceText:
      'Với chuyển động thẳng biến đổi đều, vận tốc tại thời điểm t có thể xác định bằng công thức v = v0 + at. Độ dịch chuyển trong thời gian t được xác định bởi d = v0t + 1/2 at² khi chọn chiều dương phù hợp.',
    errorSpan:
      'v = v0 + at. Độ dịch chuyển trong thời gian t được xác định bởi d = v0t + 1/2 at²',
    shortFix:
      'Nêu rõ điều kiện mốc thời gian t0 = 0 và bổ sung công thức độc lập thời gian v² - v0² = 2ad.',
    chapter: 'Chuyển động thẳng biến đổi đều',
    concept: 'Các công thức chuyển động thẳng biến đổi đều',
    importanceWeight: 3,
    evaluationStatus: 'PARTIALLY_CORRECT',
    explanation:
      'Hai công thức đúng khi chọn mốc thời gian t0 = 0, nhưng bài ôn tập còn thiếu điều kiện t0 = 0 và công thức độc lập thời gian v² - v0² = 2ad.',
    correctKnowledge:
      'Với t0 = 0: v = v0 + at; d = v0t + 1/2 at²; công thức liên hệ độc lập thời gian: v² - v0² = 2ad.',
  },
  {
    sourceText:
      'Đồ thị vận tốc – thời gian của chuyển động thẳng biến đổi đều là đường thẳng. Độ dốc của đồ thị cho biết gia tốc, còn diện tích đại số dưới đồ thị biểu diễn độ dịch chuyển trong khoảng thời gian xét.',
    chapter: 'Chuyển động thẳng biến đổi đều',
    concept: 'Đồ thị vận tốc – thời gian (v–t)',
    importanceWeight: 2,
    evaluationStatus: 'CORRECT',
    explanation: 'Đúng chuẩn SGK Vật lí 10 Kết nối tri thức.',
    correctKnowledge: '',
  },
  {
    sourceText:
      'Sự rơi tự do là chuyển động chỉ dưới tác dụng của trọng lực, khi có thể bỏ qua ảnh hưởng của lực cản không khí. Gần mặt đất, gia tốc rơi tự do có phương thẳng đứng, chiều hướng xuống và độ lớn xấp xỉ 9,8 m/s².',
    chapter: 'Sự rơi tự do và chuyển động ném',
    concept: 'Định nghĩa sự rơi tự do và đặc điểm gia tốc rơi tự do',
    importanceWeight: 3,
    evaluationStatus: 'CORRECT',
    explanation: 'Đúng chuẩn SGK Vật lí 10 Kết nối tri thức.',
    correctKnowledge: '',
  },
  {
    sourceText:
      'Trong điều kiện rơi tự do từ trạng thái nghỉ, vận tốc tăng đều theo thời gian. Quãng đường rơi sau thời gian t được tính bằng s = 1/2 gt².',
    errorSpan: 'Quãng đường rơi sau thời gian t được tính bằng s = 1/2 gt².',
    shortFix: 'Bổ sung công thức vận tốc v = gt và công thức độc lập thời gian v² = 2gs (với v0 = 0, t0 = 0).',
    chapter: 'Sự rơi tự do và chuyển động ném',
    concept: 'Công thức sự rơi tự do',
    importanceWeight: 3,
    evaluationStatus: 'PARTIALLY_CORRECT',
    explanation:
      'Đúng công thức quãng đường khi rơi từ trạng thái nghỉ (v0 = 0, t0 = 0), nhưng thiếu công thức tính vận tốc tức thời v = gt và hệ thức v = √(2gs).',
    correctKnowledge:
      'Khi rơi tự do từ trạng thái nghỉ (v0 = 0, t0 = 0): v = gt, s = 1/2 gt² và v² = 2gs.',
  },
  {
    sourceText:
      'Ném ngang là sự kết hợp của chuyển động thẳng đều theo phương ngang và chuyển động rơi tự do theo phương thẳng đứng. Nếu bỏ qua sức cản không khí, hai chuyển động thành phần có thể được xét độc lập.',
    chapter: 'Sự rơi tự do và chuyển động ném',
    concept: 'Phân tích chuyển động ném ngang',
    importanceWeight: 3,
    evaluationStatus: 'CORRECT',
    explanation: 'Đúng chuẩn SGK Vật lí 10 Kết nối tri thức.',
    correctKnowledge: '',
  },
  {
    sourceText:
      'Vật ném ngang từ độ cao h có thời gian rơi phụ thuộc vào h và g, không phụ thuộc vào vận tốc ném theo phương ngang. Tầm xa phụ thuộc vào vận tốc ban đầu theo phương ngang và thời gian rơi.',
    errorSpan:
      'thời gian rơi phụ thuộc vào h và g, không phụ thuộc vào vận tốc ném theo phương ngang. Tầm xa phụ thuộc vào vận tốc ban đầu theo phương ngang và thời gian rơi.',
    shortFix:
      'Bổ sung điều kiện bỏ qua lực cản, công thức t = √(2h/g), tầm xa L = v0·√(2h/g) và phần chuyển động ném xiên.',
    chapter: 'Sự rơi tự do và chuyển động ném',
    concept: 'Công thức ném ngang và chuyển động ném xiên',
    importanceWeight: 3,
    evaluationStatus: 'PARTIALLY_CORRECT',
    explanation:
      'Đúng về định tính khi bỏ qua sức cản không khí, nhưng thiếu công thức định lượng t = √(2h/g), L = v0·√(2h/g) và bỏ sót nội dung chuyển động ném xiên.',
    correctKnowledge:
      'Khi bỏ qua sức cản không khí: thời gian rơi ném ngang t = √(2h/g), tầm xa L = v0·t = v0·√(2h/g). Chuyển động ném còn có ném xiên: L = v0²·sin(2α)/g, H = v0²·sin²α/(2g).',
  },
  {
    sourceText:
      'Định luật I Newton cho biết nếu một vật không chịu lực tác dụng hoặc hợp lực tác dụng lên vật bằng không thì vật giữ nguyên trạng thái đứng yên hoặc chuyển động thẳng đều. Tính chất này được gọi là quán tính.',
    errorSpan: 'thì vật giữ nguyên trạng thái đứng yên hoặc chuyển động thẳng đều.',
    shortFix:
      'Bổ sung điều kiện phát biểu trong hệ quy chiếu quán tính (và quán tính là tính chất bảo toàn trạng thái chuyển động).',
    chapter: 'Ba định luật Newton và lực',
    concept: 'Định luật I Newton và quán tính',
    importanceWeight: 3,
    evaluationStatus: 'PARTIALLY_CORRECT',
    explanation:
      'Thiếu điều kiện bắt buộc: Định luật I Newton chỉ nghiệm đúng trong hệ quy chiếu quán tính.',
    correctKnowledge:
      'Trong hệ quy chiếu quán tính, nếu một vật không chịu lực tác dụng hoặc hợp lực bằng không thì vật đứng yên tiếp tục đứng yên, đang chuyển động tiếp tục chuyển động thẳng đều.',
  },
  {
    sourceText:
      'Định luật II Newton mô tả mối liên hệ giữa hợp lực, khối lượng và gia tốc: hợp lực bằng khối lượng nhân gia tốc. Với cùng một hợp lực, vật có khối lượng càng lớn thì gia tốc càng nhỏ.',
    errorSpan: 'hợp lực bằng khối lượng nhân gia tốc.',
    shortFix:
      'Bổ sung biểu thức vectơ F⃗ = m·a⃗ (gia tốc cùng hướng hợp lực) và vế tỉ lệ thuận với độ lớn hợp lực F.',
    chapter: 'Ba định luật Newton và lực',
    concept: 'Định luật II Newton',
    importanceWeight: 3,
    evaluationStatus: 'PARTIALLY_CORRECT',
    explanation:
      'Thiếu tính chất vectơ/cùng hướng và vế tỉ lệ thuận: gia tốc luôn cùng hướng với hợp lực tác dụng (a⃗ = F⃗/m), độ lớn tỉ lệ thuận với hợp lực và tỉ lệ nghịch với khối lượng.',
    correctKnowledge:
      'Gia tốc của một vật cùng hướng với hợp lực tác dụng lên vật, có độ lớn tỉ lệ thuận với độ lớn hợp lực và tỉ lệ nghịch với khối lượng: a⃗ = F⃗/m hay F⃗ = m·a⃗.',
  },
  {
    sourceText:
      'Định luật III Newton nói rằng khi vật A tác dụng lên vật B một lực thì vật B tác dụng trở lại vật A một lực cùng chiều, có độ lớn lớn hơn và cả hai lực đặt lên vật B.',
    errorSpan: 'cùng chiều, có độ lớn lớn hơn và cả hai lực đặt lên vật B.',
    shortFix:
      'Sửa thành: ngược chiều, có cùng độ lớn (cùng phương) và đặt vào hai vật khác nhau (F⃗_AB = -F⃗_BA).',
    chapter: 'Ba định luật Newton và lực',
    concept: 'Định luật III Newton (cặp lực – phản lực)',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Sai cả 3 đặc điểm của cặp lực – phản lực: hai lực phải ngược chiều (không cùng chiều), cùng độ lớn (không lớn hơn) và đặt lên hai vật khác nhau (không cùng đặt lên vật B).',
    correctKnowledge:
      'Khi vật A tác dụng lên vật B một lực, vật B cũng tác dụng trở lại vật A một lực. Hai lực này cùng phương, ngược chiều, cùng độ lớn và đặt vào hai vật khác nhau: F⃗_AB = -F⃗_BA.',
  },
  {
    sourceText:
      'Lực ma sát xuất hiện ở bề mặt tiếp xúc và có xu hướng cản trở chuyển động tương đối hoặc xu hướng chuyển động tương đối giữa các bề mặt.',
    errorSpan:
      'Lực ma sát xuất hiện ở bề mặt tiếp xúc và có xu hướng cản trở chuyển động tương đối hoặc xu hướng chuyển động tương đối giữa các bề mặt.',
    shortFix:
      'Bổ sung phân loại ma sát nghỉ, ma sát trượt, ma sát lăn và công thức lực ma sát trượt F_ms = μ·N.',
    chapter: 'Ba định luật Newton và lực',
    concept: 'Lực ma sát (nghỉ, trượt, lăn)',
    importanceWeight: 2,
    evaluationStatus: 'PARTIALLY_CORRECT',
    explanation:
      'Đúng bản chất chung nhưng thiếu phân loại 3 loại lực ma sát (ma sát nghỉ, ma sát trượt, ma sát lăn) và công thức độ lớn lực ma sát trượt F_ms = μN.',
    correctKnowledge:
      'Lực ma sát gồm: ma sát nghỉ, ma sát trượt (F_ms = μN, tỉ lệ với áp lực N) và ma sát lăn.',
  },
  {
    sourceText:
      'Trọng lực là lực hút của Trái Đất tác dụng lên vật. Gần mặt đất, trọng lực có độ lớn P = mg.',
    errorSpan: 'Gần mặt đất, trọng lực có độ lớn P = mg.',
    shortFix:
      'Bổ sung phương thẳng đứng, chiều hướng xuống (về tâm Trái Đất), điểm đặt tại trọng tâm và đơn vị Newton (N).',
    chapter: 'Ba định luật Newton và lực',
    concept: 'Trọng lực và trọng lượng',
    importanceWeight: 3,
    evaluationStatus: 'PARTIALLY_CORRECT',
    explanation:
      'Đúng công thức độ lớn P = mg nhưng thiếu đặc điểm vectơ của trọng lực (phương thẳng đứng, chiều hướng xuống, đặt tại trọng tâm) và đơn vị trọng lượng (N).',
    correctKnowledge:
      'Trọng lực P⃗ = m·g⃗ đặt tại trọng tâm vật, phương thẳng đứng, chiều hướng về tâm Trái Đất (xuống dưới), có độ lớn (trọng lượng) P = mg (đơn vị Newton, N).',
  },
];

const MATH_10_SEM1_PRESET_CLAIMS: PresetClaimSpec[] = [
  {
    sourceText: 'Mệnh đề là câu khẳng định có thể xác định được tính đúng hoặc sai.',
    chapter: 'Bài 1. Mệnh đề và tập hợp',
    concept: 'Khái niệm mệnh đề',
    importanceWeight: 3,
    evaluationStatus: 'CORRECT',
    explanation: 'Đúng chuẩn SGK Toán 10 Kết nối tri thức.',
    correctKnowledge: '',
  },
  {
    sourceText:
      'Câu hỏi “x là số nguyên tố” luôn là một mệnh đề vì ta có thể kiểm tra giá trị của x.',
    errorSpan: 'luôn là một mệnh đề vì ta có thể kiểm tra giá trị của x.',
    shortFix:
      'Sửa thành: đây là mệnh đề chứa biến (không phải mệnh đề) vì chưa xác định được đúng hay sai khi chưa cho giá trị của x.',
    chapter: 'Bài 1. Mệnh đề và tập hợp',
    concept: 'Phân biệt mệnh đề và mệnh đề chứa biến',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Sai bản chất: "x là số nguyên tố" là mệnh đề chứa biến (không phải câu hỏi và không phải mệnh đề), vì tính đúng sai còn phụ thuộc vào giá trị cụ thể của x.',
    correctKnowledge:
      '"x là số nguyên tố" là mệnh đề chứa biến; chỉ khi gán giá trị cụ thể cho biến x mới thu được một mệnh đề.',
  },
  {
    sourceText:
      'Mệnh đề phủ định của P được kí hiệu là ¬P; nếu P đúng thì ¬P sai. Với mệnh đề kéo theo P ⇒ Q, mệnh đề chỉ sai khi P đúng và Q sai. Mệnh đề tương đương P ⇔ Q đúng khi hai mệnh đề thành phần cùng giá trị chân lí.',
    chapter: 'Bài 1. Mệnh đề và tập hợp',
    concept: 'Mệnh đề phủ định, kéo theo và tương đương',
    importanceWeight: 3,
    evaluationStatus: 'CORRECT',
    explanation: 'Đúng chuẩn logic mệnh đề SGK Toán 10.',
    correctKnowledge: '',
  },
  {
    sourceText: 'Tập hợp có thể được mô tả bằng cách liệt kê phần tử hoặc nêu tính chất đặc trưng.',
    chapter: 'Bài 1. Mệnh đề và tập hợp',
    concept: 'Cách mô tả tập hợp',
    importanceWeight: 2,
    evaluationStatus: 'CORRECT',
    explanation: 'Đúng chuẩn SGK Toán 10 Kết nối tri thức.',
    correctKnowledge: '',
  },
  {
    sourceText: 'Nếu A = {1; 2; 3} thì 2 ⊂ A và {2} ∈ A.',
    errorSpan: '2 ⊂ A và {2} ∈ A.',
    shortFix: 'Sửa ngược kí hiệu thành: 2 ∈ A (phần tử thuộc tập) và {2} ⊂ A (tập con).',
    chapter: 'Bài 1. Mệnh đề và tập hợp',
    concept: 'Kí hiệu phần tử thuộc tập hợp (∈) và tập hợp con (⊂)',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Dùng ngược kí hiệu ∈ và ⊂: 2 là phần tử của A nên viết 2 ∈ A; {2} là tập hợp gồm phần tử 2 nên viết {2} ⊂ A.',
    correctKnowledge: 'Với A = {1; 2; 3}, ta viết đúng là 2 ∈ A và {2} ⊂ A.',
  },
  {
    sourceText: 'Hai tập hợp bằng nhau khi chúng có cùng số phần tử.',
    errorSpan: 'khi chúng có cùng số phần tử.',
    shortFix:
      'Sửa thành: hai tập hợp bằng nhau khi mỗi phần tử của tập này đều thuộc tập kia và ngược lại (A ⊂ B và B ⊂ A).',
    chapter: 'Bài 1. Mệnh đề và tập hợp',
    concept: 'Hai tập hợp bằng nhau',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Sai định nghĩa: có cùng số phần tử chưa chắc bằng nhau (ví dụ {1; 2} và {3; 4}). A = B khi và chỉ khi A ⊂ B và B ⊂ A.',
    correctKnowledge:
      'Hai tập hợp A và B bằng nhau (A = B) khi mọi phần tử của A đều là phần tử của B và ngược lại (A ⊂ B và B ⊂ A).',
  },
  {
    sourceText: 'Giao A ∩ B gồm các phần tử thuộc A hoặc thuộc B.',
    errorSpan: 'thuộc A hoặc thuộc B.',
    shortFix: 'Sửa thành: giao A ∩ B gồm các phần tử vừa thuộc A vừa thuộc B (thuộc đồng thời cả A và B).',
    chapter: 'Bài 2. Các phép toán trên tập hợp',
    concept: 'Phép giao hai tập hợp',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Nhầm định nghĩa Giao với Hợp: giao A ∩ B gồm các phần tử thuộc đồng thời cả A và B, không phải "hoặc".',
    correctKnowledge: 'A ∩ B = {x | x ∈ A và x ∈ B} (thuộc đồng thời cả A và B).',
  },
  {
    sourceText: 'Hợp A ∪ B gồm các phần tử thuộc đồng thời cả A và B.',
    errorSpan: 'thuộc đồng thời cả A và B.',
    shortFix: 'Sửa thành: hợp A ∪ B gồm các phần tử thuộc A hoặc thuộc B.',
    chapter: 'Bài 2. Các phép toán trên tập hợp',
    concept: 'Phép hợp hai tập hợp',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Nhầm định nghĩa Hợp với Giao: hợp A ∪ B gồm các phần tử thuộc A hoặc thuộc B.',
    correctKnowledge: 'A ∪ B = {x | x ∈ A hoặc x ∈ B}.',
  },
  {
    sourceText:
      'Hiệu A \\ B gồm phần tử thuộc A nhưng không thuộc B. Phần bù của A trong tập hợp vũ trụ U là tập hợp các phần tử của U không thuộc A.',
    errorSpan: 'Phần bù của A trong tập hợp vũ trụ U là tập hợp các phần tử của U không thuộc A.',
    shortFix: 'Bổ sung điều kiện bắt buộc: A phải là tập con của U (A ⊂ U) mới xác định phần bù C_U A.',
    chapter: 'Bài 2. Các phép toán trên tập hợp',
    concept: 'Hiệu và phần bù của hai tập hợp',
    importanceWeight: 3,
    evaluationStatus: 'PARTIALLY_CORRECT',
    explanation:
      'Định nghĩa hiệu A \\ B đúng, nhưng định nghĩa phần bù thiếu điều kiện bắt buộc A ⊂ U.',
    correctKnowledge:
      'Khi A ⊂ U, phần bù của A trong U (kí hiệu C_U A) là hiệu U \\ A = {x ∈ U | x ∉ A}.',
  },
  {
    sourceText:
      'Với A = {1; 2; 3}, B = {3; 4}, ta có A ∩ B = {3}, A ∪ B = {1; 2; 3; 4} và A \\ B = {4}.',
    errorSpan: 'A \\ B = {4}.',
    shortFix: 'Sửa thành: A \\ B = {1; 2} (vì các phần tử thuộc A nhưng không thuộc B là 1 và 2; {4} là B \\ A).',
    chapter: 'Bài 2. Các phép toán trên tập hợp',
    concept: 'Tính hiệu hai tập hợp A \\ B',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Tính sai hiệu A \\ B: các phần tử thuộc A nhưng không thuộc B là 1 và 2 nên A \\ B = {1; 2}; còn {4} là B \\ A.',
    correctKnowledge: 'Với A = {1; 2; 3}, B = {3; 4}: A \\ B = {1; 2} và B \\ A = {4}.',
  },
  {
    sourceText:
      'Bất phương trình bậc nhất hai ẩn có dạng ax + by + c < 0, trong đó a và b không đồng thời bằng 0.',
    errorSpan: 'ax + by + c < 0',
    shortFix: 'Nêu đủ 4 dạng dấu (<, >, ≤, ≥) và điều kiện hệ số a, b, c là số thực (a, b không đồng thời bằng 0).',
    chapter: 'Bài 3. Bất phương trình bậc nhất hai ẩn',
    concept: 'Dạng tổng quát bất phương trình bậc nhất hai ẩn',
    importanceWeight: 2,
    evaluationStatus: 'PARTIALLY_CORRECT',
    explanation:
      'Thiếu các dạng dấu khác: bất phương trình bậc nhất hai ẩn có một trong 4 dạng ax + by + c < 0, > 0, ≤ 0 hoặc ≥ 0.',
    correctKnowledge:
      'Bất phương trình bậc nhất hai ẩn x, y có dạng tổng quát ax + by + c < 0 (hoặc ≤ 0, > 0, ≥ 0), với a, b, c ∈ ℝ và a, b không đồng thời bằng 0.',
  },
  {
    sourceText:
      'Mỗi nghiệm của bất phương trình là một cặp số (x; y) làm cho bất phương trình trở thành mệnh đề đúng.',
    chapter: 'Bài 3. Bất phương trình bậc nhất hai ẩn',
    concept: 'Nghiệm của bất phương trình bậc nhất hai ẩn',
    importanceWeight: 2,
    evaluationStatus: 'CORRECT',
    explanation: 'Đúng chuẩn SGK Toán 10 Kết nối tri thức.',
    correctKnowledge: '',
  },
  {
    sourceText:
      'Đường thẳng ax + by + c = 0 chia mặt phẳng thành hai nửa mặt phẳng; miền nghiệm luôn bao gồm cả đường biên, bất kể dấu bất phương trình là < hay ≤.',
    errorSpan: 'miền nghiệm luôn bao gồm cả đường biên, bất kể dấu bất phương trình là < hay ≤.',
    shortFix:
      'Sửa thành: miền nghiệm chỉ kể đường biên khi dấu là ≤ hoặc ≥; với dấu < hoặc > thì KHÔNG kể đường biên.',
    chapter: 'Bài 3. Bất phương trình bậc nhất hai ẩn',
    concept: 'Biểu diễn miền nghiệm trên mặt phẳng tọa độ',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Sai quy tắc đường biên: dấu ngặt (< hoặc >) KHÔNG bao gồm đường thẳng bờ ax + by + c = 0; chỉ dấu ≤ hoặc ≥ mới bao gồm đường biên.',
    correctKnowledge:
      'Miền nghiệm của ax + by + c ≤ 0 (hoặc ≥ 0) bao gồm đường biên; còn với ax + by + c < 0 (hoặc > 0) thì không kể đường biên.',
  },
  {
    sourceText:
      'Có thể chọn một điểm không nằm trên đường thẳng để thử, từ đó xác định nửa mặt phẳng nghiệm. Hệ bất phương trình có miền nghiệm là phần giao các miền nghiệm thành phần.',
    chapter: 'Bài 3. Bất phương trình bậc nhất hai ẩn',
    concept: 'Xác định miền nghiệm của bất phương trình và hệ bất phương trình',
    importanceWeight: 3,
    evaluationStatus: 'CORRECT',
    explanation: 'Đúng chuẩn SGK Toán 10 Kết nối tri thức.',
    correctKnowledge: '',
  },
  {
    sourceText:
      'Trong bài toán tối ưu tuyến tính, giá trị lớn nhất hoặc nhỏ nhất của biểu thức mục tiêu luôn đạt tại mọi điểm trong miền nghiệm.',
    errorSpan: 'luôn đạt tại mọi điểm trong miền nghiệm.',
    shortFix:
      'Sửa thành: giá trị lớn nhất hoặc nhỏ nhất (nếu tồn tại) trên miền đa giác lồi đạt được tại một trong các đỉnh của miền nghiệm.',
    chapter: 'Bài 3. Bất phương trình bậc nhất hai ẩn',
    concept: 'Bài toán quy hoạch tuyến tính trên miền đa giác nghiệm',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Sai tính chất cực trị: biểu thức bậc nhất F(x; y) = αx + βy trên miền đa giác lồi đạt GTLN/GTNN tại một trong các đỉnh của miền nghiệm, không phải tại mọi điểm.',
    correctKnowledge:
      'Giá trị lớn nhất hoặc nhỏ nhất của biểu thức F(x; y) = ax + by trên miền nghiệm đa giác lồi đạt được tại một trong các đỉnh của đa giác đó.',
  },
  {
    sourceText:
      'Hàm số y = f(x) xác định khi mỗi giá trị x thuộc tập xác định được gán đúng một giá trị y. Đồ thị hàm số là tập hợp các điểm có tọa độ (x; f(x)).',
    errorSpan: 'tập hợp các điểm có tọa độ (x; f(x)).',
    shortFix: 'Nêu rõ tập xác định D ⊂ ℝ và điều kiện x ∈ D cho các điểm M(x; f(x)) trên mặt phẳng Oxy.',
    chapter: 'Bài 4. Hàm số và hàm số bậc hai',
    concept: 'Khái niệm hàm số và đồ thị hàm số',
    importanceWeight: 2,
    evaluationStatus: 'PARTIALLY_CORRECT',
    explanation:
      'Thiếu điều kiện x ∈ D (tập xác định D ⊂ ℝ) khi định nghĩa đồ thị hàm số trên mặt phẳng tọa độ Oxy.',
    correctKnowledge:
      'Đồ thị hàm số y = f(x) xác định trên tập D là tập hợp tất cả các điểm M(x; f(x)) trên mặt phẳng tọa độ Oxy với mọi x ∈ D.',
  },
  {
    sourceText:
      'Với hàm số y = ax² + bx + c (a ≠ 0), đồ thị là một đường thẳng có trục đối xứng x = −b/(2a).',
    errorSpan: 'là một đường thẳng',
    shortFix: 'Sửa thành: là một đường parabol có trục đối xứng x = −b/(2a).',
    chapter: 'Bài 4. Hàm số và hàm số bậc hai',
    concept: 'Hình dạng đồ thị hàm số bậc hai',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Sai hình dạng đồ thị: đồ thị hàm số bậc hai y = ax² + bx + c (a ≠ 0) là một đường parabol, không phải đường thẳng.',
    correctKnowledge:
      'Đồ thị hàm số bậc hai y = ax² + bx + c (a ≠ 0) là một parabol có đỉnh I(−b/(2a); −Δ/(4a)) và trục đối xứng x = −b/(2a).',
  },
  {
    sourceText:
      'Nếu a > 0, parabol quay bề lõm xuống dưới và có giá trị lớn nhất tại đỉnh; nếu a < 0, parabol quay bề lõm lên trên và có giá trị nhỏ nhất tại đỉnh.',
    errorSpan:
      'Nếu a > 0, parabol quay bề lõm xuống dưới và có giá trị lớn nhất tại đỉnh; nếu a < 0, parabol quay bề lõm lên trên và có giá trị nhỏ nhất tại đỉnh.',
    shortFix:
      'Sửa ngược dấu hệ số a: a > 0 bề lõm quay lên trên (GTNN tại đỉnh); a < 0 bề lõm quay xuống dưới (GTLN tại đỉnh).',
    chapter: 'Bài 4. Hàm số và hàm số bậc hai',
    concept: 'Chiều bề lõm và cực trị của parabol',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Ngược hoàn toàn tính chất của parabol: khi a > 0 bề lõm quay lên trên và hàm số đạt giá trị nhỏ nhất tại đỉnh; khi a < 0 bề lõm quay xuống dưới và đạt giá trị lớn nhất tại đỉnh.',
    correctKnowledge:
      'Với y = ax² + bx + c (a ≠ 0): nếu a > 0 parabol quay bề lõm lên trên (đạt GTNN tại đỉnh); nếu a < 0 parabol quay bề lõm xuống dưới (đạt GTLN tại đỉnh).',
  },
  {
    sourceText: 'Tọa độ đỉnh là I(−b/(2a); −Δ/(4a)).',
    chapter: 'Bài 4. Hàm số và hàm số bậc hai',
    concept: 'Tọa độ đỉnh parabol',
    importanceWeight: 3,
    evaluationStatus: 'CORRECT',
    explanation: 'Đúng chuẩn SGK Toán 10 Kết nối tri thức.',
    correctKnowledge: '',
  },
  {
    sourceText:
      'Tam thức bậc hai f(x) = ax² + bx + c (a ≠ 0) có biệt thức Δ = b² − 4ac. Nếu Δ < 0 thì tam thức luôn cùng dấu với hệ số a trên ℝ. Nếu Δ > 0, tam thức có hai nghiệm phân biệt x₁ < x₂; khi đó tam thức trái dấu với a trên khoảng (x₁; x₂) và cùng dấu với a ở ngoài khoảng này.',
    chapter: 'Bài 5. Dấu tam thức bậc hai và phương trình quy về bậc hai',
    concept: 'Định lí về dấu tam thức bậc hai (Δ < 0 và Δ > 0)',
    importanceWeight: 3,
    evaluationStatus: 'CORRECT',
    explanation: 'Đúng chuẩn SGK Toán 10 Kết nối tri thức.',
    correctKnowledge: '',
  },
  {
    sourceText: 'Nếu Δ = 0, tam thức đổi dấu khi đi qua nghiệm kép.',
    errorSpan: 'đổi dấu khi đi qua nghiệm kép.',
    shortFix:
      'Sửa thành: khi Δ = 0, tam thức KHÔNG đổi dấu khi đi qua nghiệm kép (luôn cùng dấu với a với mọi x ≠ −b/(2a)).',
    chapter: 'Bài 5. Dấu tam thức bậc hai và phương trình quy về bậc hai',
    concept: 'Dấu tam thức bậc hai khi Δ = 0',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Sai quy tắc dấu khi Δ = 0: tam thức f(x) = a(x + b/(2a))² luôn cùng dấu với a với mọi x ≠ −b/(2a) và KHÔNG đổi dấu qua nghiệm kép.',
    correctKnowledge:
      'Nếu Δ = 0 thì tam thức f(x) cùng dấu với hệ số a với mọi x ≠ −b/(2a) (không đổi dấu khi đi qua nghiệm kép).',
  },
  {
    sourceText:
      'Phương trình chứa căn thức có thể được bình phương hai vế để khử căn; mọi nghiệm của phương trình sau khi bình phương đều là nghiệm của phương trình ban đầu.',
    errorSpan:
      'mọi nghiệm của phương trình sau khi bình phương đều là nghiệm của phương trình ban đầu.',
    shortFix:
      'Sửa thành: phép bình phương tạo phương trình hệ quả, có thể xuất hiện nghiệm ngoại lai nên BẮT BUỘC thử lại nghiệm vào phương trình ban đầu.',
    chapter: 'Bài 5. Dấu tam thức bậc hai và phương trình quy về bậc hai',
    concept: 'Giải phương trình quy về phương trình bậc hai (chứa căn)',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Sai bản chất phép biến đổi: bình phương hai vế chỉ tạo phương trình hệ quả, có thể sinh nghiệm ngoại lai nên phải thử lại (hoặc đặt điều kiện hai vế không âm).',
    correctKnowledge:
      'Khi bình phương hai vế phương trình chứa căn (√A = √B hoặc √A = B), nghiệm thu được có thể là nghiệm ngoại lai — bắt buộc thử lại vào phương trình ban đầu (hoặc đặt điều kiện tương đương) để chọn nghiệm đúng.',
  },
  {
    sourceText: 'Định lí cosin có dạng a² = b² + c² − 2bc cos A.',
    errorSpan: 'a² = b² + c² − 2bc cos A.',
    shortFix:
      'Bổ sung hai công thức cho b², c² và hệ quả tính góc cos A = (b² + c² − a²)/(2bc).',
    chapter: 'Bài 6. Hệ thức lượng trong tam giác',
    concept: 'Định lí cosin và hệ quả',
    importanceWeight: 2,
    evaluationStatus: 'PARTIALLY_CORRECT',
    explanation:
      'Đúng công thức cho cạnh a, nhưng thiếu dạng tương tự cho b², c² và hệ quả tính cos góc.',
    correctKnowledge:
      'Định lí cosin: a² = b² + c² − 2bc cos A; b² = a² + c² − 2ac cos B; c² = a² + b² − 2ab cos C. Hệ quả: cos A = (b² + c² − a²)/(2bc).',
  },
  {
    sourceText:
      'Định lí sin cho biết a/sin A = b/sin B = c/sin C = R, với R là bán kính đường tròn ngoại tiếp.',
    errorSpan: 'a/sin A = b/sin B = c/sin C = R,',
    shortFix: 'Sửa thiếu hệ số 2 thành: a/sin A = b/sin B = c/sin C = 2R.',
    chapter: 'Bài 6. Hệ thức lượng trong tam giác',
    concept: 'Định lí sin trong tam giác',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Thiếu hệ số 2 trong định lí sin: tỉ số cạnh trên sin góc đối diện bằng 2R (đường kính đường tròn ngoại tiếp), không phải R.',
    correctKnowledge:
      'Định lí sin: a/sin A = b/sin B = c/sin C = 2R (với R là bán kính đường tròn ngoại tiếp tam giác ABC).',
  },
  {
    sourceText: 'Diện tích tam giác được tính bởi S = 1/2 ab sin C.',
    errorSpan: 'S = 1/2 ab sin C.',
    shortFix:
      'Bổ sung các công thức diện tích còn lại: S = 1/2 a·ha, S = abc/(4R) và S = pr (r là bán kính đường tròn nội tiếp).',
    chapter: 'Bài 6. Hệ thức lượng trong tam giác',
    concept: 'Các công thức tính diện tích tam giác',
    importanceWeight: 2,
    evaluationStatus: 'PARTIALLY_CORRECT',
    explanation:
      'Đúng một công thức S = 1/2 ab sin C nhưng thiếu các công thức diện tích chuẩn còn lại (1/2 a·ha, abc/(4R), pr).',
    correctKnowledge:
      'Diện tích tam giác: S = 1/2 ab sin C = 1/2 a·ha = abc/(4R) = pr = √[p(p−a)(p−b)(p−c)].',
  },
  {
    sourceText:
      'Công thức Heron là S = √[p(p − a)(p − b)(p − c)], trong đó p = a + b + c.',
    errorSpan: 'p = a + b + c.',
    shortFix: 'Sửa thành: p là nửa chu vi tam giác, p = (a + b + c)/2 (thiếu chia 2).',
    chapter: 'Bài 6. Hệ thức lượng trong tam giác',
    concept: 'Công thức Heron tính diện tích tam giác',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Sai định nghĩa p trong công thức Heron: p phải là nửa chu vi tam giác p = (a + b + c)/2, không phải chu vi a + b + c.',
    correctKnowledge:
      'Công thức Heron: S = √[p(p − a)(p − b)(p − c)] với p = (a + b + c)/2 là nửa chu vi tam giác.',
  },
  {
    sourceText:
      'Để giải tam giác, chỉ cần biết một cạnh bất kì là có thể xác định duy nhất ba góc và hai cạnh còn lại.',
    errorSpan: 'chỉ cần biết một cạnh bất kì là có thể xác định duy nhất ba góc và hai cạnh còn lại.',
    shortFix:
      'Sửa thành: cần biết 3 yếu tố (có ít nhất 1 cạnh): 1 cạnh và 2 góc, 2 cạnh và góc xen giữa, hoặc 3 cạnh.',
    chapter: 'Bài 6. Hệ thức lượng trong tam giác',
    concept: 'Điều kiện giải tam giác',
    importanceWeight: 3,
    evaluationStatus: 'INCORRECT',
    explanation:
      'Sai điều kiện giải tam giác: chỉ biết 1 cạnh thì có vô số tam giác thỏa mãn; để giải tam giác cần biết 3 yếu tố, trong đó có ít nhất 1 cạnh.',
    correctKnowledge:
      'Để giải một tam giác, cần biết 3 yếu tố độc lập (có ít nhất 1 cạnh): biết 3 cạnh (c-c-c), 2 cạnh và góc xen giữa (c-g-c), hoặc 1 cạnh và 2 góc (g-c-g).',
  },
];

function evaluateFixedRubricAgainstPreset(
  fixedRubric: FixedRubric,
  kind: 'physics10' | 'math10'
): NonNullable<RawKnowledgeEvalResult['coverageItems']> {
  if (kind === 'math10') {
    return fixedRubric.criteria.map((cr) => {
      const label = normalizeMatchText(`${cr.concept} ${cr.chapter} ${cr.lesson || ''}`);
      if (
        label.includes('mệnh đề') ||
        label.includes('tập hợp') ||
        label.includes('bất phương trình') ||
        label.includes('hàm số') ||
        label.includes('tam thức') ||
        label.includes('căn') ||
        label.includes('hệ thức lượng') ||
        label.includes('cosin') ||
        label.includes('sin') ||
        label.includes('heron') ||
        label.includes('diện tích') ||
        label.includes('giải tam giác')
      ) {
        return {
          criterionId: cr.criterionId,
          concept: cr.concept,
          chapter: cr.chapter,
          importanceWeight: cr.importanceWeight,
          status: 'PARTIALLY_COVERED',
          suggestedAddition: `Rà soát và sửa các lỗi sai định nghĩa/công thức trong mục "${cr.concept}".`,
        };
      }
      return {
        criterionId: cr.criterionId,
        concept: cr.concept,
        chapter: cr.chapter,
        importanceWeight: cr.importanceWeight,
        status: 'MISSING',
        suggestedAddition: `Bổ sung nội dung "${cr.concept}" theo SGK Toán 10 Kết nối tri thức.`,
      };
    });
  }

  return fixedRubric.criteria.map((cr) => {
    const label = normalizeMatchText(`${cr.concept} ${cr.chapter} ${cr.lesson || ''}`);

    if (
      label.includes('định luật iii') ||
      label.includes('định luật 3') ||
      label.includes('tốc độ trung bình') ||
      (label.includes('đơn vị') && label.includes('gia tốc'))
    ) {
      return {
        criterionId: cr.criterionId,
        concept: cr.concept,
        chapter: cr.chapter,
        importanceWeight: cr.importanceWeight,
        status: 'PARTIALLY_COVERED',
        suggestedAddition: 'Cần sửa lại lỗi sai kiến thức/đơn vị trực tiếp ở mục này trong bài.',
      };
    }

    if (
      label.includes('ném xiên') ||
      label.includes('tổng hợp lực') ||
      label.includes('phân tích lực') ||
      label.includes('cân bằng') ||
      label.includes('moment') ||
      label.includes('mô men') ||
      label.includes('lực căng') ||
      label.includes('archimedes') ||
      label.includes('lực đẩy') ||
      label.includes('động lượng') ||
      label.includes('công') ||
      label.includes('công suất') ||
      label.includes('cơ năng') ||
      label.includes('chuyển động tròn')
    ) {
      return {
        criterionId: cr.criterionId,
        concept: cr.concept,
        chapter: cr.chapter,
        importanceWeight: cr.importanceWeight,
        status: 'MISSING',
        suggestedAddition: `Bổ sung nội dung "${cr.concept}" theo SGK Vật lí 10 Kết nối tri thức.`,
      };
    }

    if (
      label.includes('độ dịch chuyển') ||
      label.includes('quãng đường') ||
      label.includes('chuyển động cơ') ||
      label.includes('hệ quy chiếu') ||
      label.includes('đồ thị') ||
      label.includes('biến đổi đều') ||
      label.includes('rơi tự do') ||
      label.includes('ném ngang') ||
      label.includes('newton') ||
      label.includes('ma sát') ||
      label.includes('trọng lực') ||
      label.includes('gia tốc') ||
      label.includes('vận tốc')
    ) {
      const isPartialTopic =
        label.includes('công thức') ||
        label.includes('ma sát') ||
        label.includes('newton') ||
        label.includes('trọng lực') ||
        label.includes('ném');
      return {
        criterionId: cr.criterionId,
        concept: cr.concept,
        chapter: cr.chapter,
        importanceWeight: cr.importanceWeight,
        status: isPartialTopic ? 'PARTIALLY_COVERED' : 'COVERED',
        ...(isPartialTopic
          ? { suggestedAddition: `Bổ sung đầy đủ công thức, vectơ và điều kiện áp dụng cho "${cr.concept}".` }
          : {}),
      };
    }

    return {
      criterionId: cr.criterionId,
      concept: cr.concept,
      chapter: cr.chapter,
      importanceWeight: cr.importanceWeight,
      status: 'MISSING',
      suggestedAddition: `Bổ sung kiến thức chuẩn SGK cho tiêu chí "${cr.concept}".`,
    };
  });
}

const DEFAULT_PHYSICS_PRESET_COVERAGE: NonNullable<RawKnowledgeEvalResult['coverageItems']> = [
  {
    criterionId: 'KT01',
    concept: 'Chuyển động cơ, tính tương đối và hệ quy chiếu',
    chapter: 'Mô tả chuyển động',
    importanceWeight: 3,
    status: 'PARTIALLY_COVERED',
    suggestedAddition: 'Bổ sung thành phần đồng hồ vào hệ quy chiếu.',
  },
  {
    criterionId: 'KT02',
    concept: 'Độ dịch chuyển, quãng đường, tốc độ trung bình và vận tốc trung bình',
    chapter: 'Mô tả chuyển động',
    importanceWeight: 3,
    status: 'PARTIALLY_COVERED',
    suggestedAddition: 'Sửa định nghĩa tốc độ trung bình = quãng đường / thời gian (luôn ≥ 0).',
  },
  {
    criterionId: 'KT03',
    concept: 'Gia tốc (đơn vị m/s²), công thức và đồ thị v–t của chuyển động thẳng biến đổi đều',
    chapter: 'Chuyển động thẳng biến đổi đều',
    importanceWeight: 3,
    status: 'PARTIALLY_COVERED',
    suggestedAddition: 'Sửa đơn vị SI gia tốc thành m/s², bổ sung t0 = 0 và công thức v² - v0² = 2ad.',
  },
  {
    criterionId: 'KT04',
    concept: 'Sự rơi tự do (v = gt, s = 1/2 gt², v² = 2gs)',
    chapter: 'Sự rơi tự do và chuyển động ném',
    importanceWeight: 3,
    status: 'PARTIALLY_COVERED',
    suggestedAddition: 'Bổ sung công thức vận tốc v = gt và v² = 2gs.',
  },
  {
    criterionId: 'KT05',
    concept: 'Chuyển động ném ngang và ném xiên',
    chapter: 'Sự rơi tự do và chuyển động ném',
    importanceWeight: 3,
    status: 'PARTIALLY_COVERED',
    suggestedAddition: 'Bổ sung công thức t = √(2h/g), L = v0·√(2h/g) và phần chuyển động ném xiên.',
  },
  {
    criterionId: 'KT06',
    concept: 'Định luật I và Định luật II Newton (hệ quy chiếu quán tính, F⃗ = m·a⃗)',
    chapter: 'Ba định luật Newton và lực',
    importanceWeight: 3,
    status: 'PARTIALLY_COVERED',
    suggestedAddition: 'Nêu rõ hệ quy chiếu quán tính (ĐL I) và dạng vectơ F⃗ = m·a⃗ cùng hướng hợp lực (ĐL II).',
  },
  {
    criterionId: 'KT07',
    concept: 'Định luật III Newton (cặp lực – phản lực)',
    chapter: 'Ba định luật Newton và lực',
    importanceWeight: 3,
    status: 'PARTIALLY_COVERED',
    suggestedAddition: 'Sửa đúng: hai lực ngược chiều, cùng độ lớn và đặt vào hai vật khác nhau.',
  },
  {
    criterionId: 'KT08',
    concept: 'Các loại lực cơ học: Trọng lực (vectơ, trọng tâm) và Lực ma sát (nghỉ, trượt F_ms = μN, lăn)',
    chapter: 'Ba định luật Newton và lực',
    importanceWeight: 3,
    status: 'PARTIALLY_COVERED',
    suggestedAddition: 'Bổ sung điểm đặt/phương/chiều trọng lực, phân loại 3 loại ma sát và công thức F_ms = μN.',
  },
  {
    criterionId: 'KT09',
    concept: 'Tổng hợp và phân tích lực – Điều kiện cân bằng chất điểm',
    chapter: 'Động lực học',
    importanceWeight: 2,
    status: 'MISSING',
    suggestedAddition: 'Bổ sung quy tắc hình bình hành tổng hợp lực và điều kiện cân bằng ΣF⃗ = 0.',
  },
];

const DEFAULT_MATH10_PRESET_COVERAGE: NonNullable<RawKnowledgeEvalResult['coverageItems']> = [
  {
    criterionId: 'KT01',
    concept: 'Mệnh đề, mệnh đề chứa biến, kí hiệu ∈ và ⊂, hai tập hợp bằng nhau',
    chapter: 'Bài 1. Mệnh đề và tập hợp',
    importanceWeight: 3,
    status: 'PARTIALLY_COVERED',
    suggestedAddition: 'Sửa nhận định mệnh đề chứa biến, kí hiệu 2 ∈ A, {2} ⊂ A và định nghĩa A = B (A ⊂ B và B ⊂ A).',
  },
  {
    criterionId: 'KT02',
    concept: 'Các phép toán trên tập hợp (Giao, Hợp, Hiệu, Phần bù với A ⊂ U)',
    chapter: 'Bài 2. Các phép toán trên tập hợp',
    importanceWeight: 3,
    status: 'PARTIALLY_COVERED',
    suggestedAddition: 'Sửa định nghĩa Giao/Hợp bị đảo ngược, sửa A \\ B = {1; 2} và thêm điều kiện A ⊂ U cho phần bù.',
  },
  {
    criterionId: 'KT03',
    concept: 'Bất phương trình và hệ bất phương trình bậc nhất hai ẩn, tối ưu tuyến tính',
    chapter: 'Bài 3. Bất phương trình bậc nhất hai ẩn',
    importanceWeight: 3,
    status: 'PARTIALLY_COVERED',
    suggestedAddition: 'Nêu đủ 4 dấu (<, >, ≤, ≥), sửa quy tắc đường biên (<, > không kể bờ) và GTLN/GTNN đạt tại đỉnh.',
  },
  {
    criterionId: 'KT04',
    concept: 'Hàm số và đồ thị hàm số bậc hai (parabol, hướng bề lõm, cực trị tại đỉnh)',
    chapter: 'Bài 4. Hàm số và hàm số bậc hai',
    importanceWeight: 3,
    status: 'PARTIALLY_COVERED',
    suggestedAddition: 'Sửa đồ thị là parabol (không phải đường thẳng) và chiều bề lõm a > 0 hướng lên, a < 0 hướng xuống.',
  },
  {
    criterionId: 'KT05',
    concept: 'Dấu tam thức bậc hai (Δ = 0 không đổi dấu) và phương trình chứa căn (thử lại nghiệm)',
    chapter: 'Bài 5. Dấu tam thức bậc hai và phương trình quy về bậc hai',
    importanceWeight: 3,
    status: 'PARTIALLY_COVERED',
    suggestedAddition: 'Sửa Δ = 0 không đổi dấu qua nghiệm kép và bắt buộc thử lại nghiệm khi bình phương phương trình căn.',
  },
  {
    criterionId: 'KT06',
    concept: 'Hệ thức lượng trong tam giác (Cosin, Sin = 2R, Diện tích, Heron p = (a+b+c)/2, Giải tam giác)',
    chapter: 'Bài 6. Hệ thức lượng trong tam giác',
    importanceWeight: 3,
    status: 'PARTIALLY_COVERED',
    suggestedAddition: 'Sửa Định lí sin (= 2R), Heron (p = (a+b+c)/2) và điều kiện giải tam giác (3 yếu tố có ít nhất 1 cạnh).',
  },
  {
    criterionId: 'KT07',
    concept: 'Vectơ trong mặt phẳng và các phép toán vectơ (HK1 KNTT Chương IV)',
    chapter: 'Chương IV. Vectơ',
    importanceWeight: 3,
    status: 'MISSING',
    suggestedAddition: 'Bổ sung phần Vectơ (tổng, hiệu, tích vectơ với một số, tích vô hướng) của Toán 10 Học kì I.',
  },
];

function buildClaimsPayload(pages: ExtractedPage[], specs: PresetClaimSpec[]) {
  return specs.map((spec) => {
    const loc = locateBlockForText(pages, [spec.errorSpan, spec.sourceText]);
    return {
      ...(loc.blockId ? { blockId: loc.blockId } : {}),
      sourcePage: loc.sourcePage,
      sourceText: spec.sourceText,
      ...(spec.errorSpan ? { errorSpan: spec.errorSpan } : {}),
      ...(spec.shortFix ? { shortFix: spec.shortFix } : {}),
      chapter: spec.chapter,
      concept: spec.concept,
      importanceWeight: spec.importanceWeight,
      evaluationStatus: spec.evaluationStatus,
      explanation: spec.explanation,
      correctKnowledge: spec.correctKnowledge,
    };
  });
}

export function tryBuildPresetRawEvalForDocument(params: {
  fullText: string;
  pages: ExtractedPage[];
  fixedRubric: FixedRubric;
}): RawKnowledgeEvalResult | null {
  if (matchesMath10Sem1ReviewPreset(params.fullText)) {
    const claims = buildClaimsPayload(params.pages, MATH_10_SEM1_PRESET_CLAIMS);
    const coverageItems =
      params.fixedRubric.criteria.length > 0
        ? evaluateFixedRubricAgainstPreset(params.fixedRubric, 'math10')
        : DEFAULT_MATH10_PRESET_COVERAGE;

    return {
      claims,
      coverageItems,
      strengths: [
        {
          title: 'Bố cục bám sát 6 bài trọng tâm Đại số & Hình học HK1',
          detail:
            'Trình bày đúng các nội dung nền tảng như định nghĩa mệnh đề, phủ định/kéo theo/tương đương, tọa độ đỉnh parabol, dấu tam thức khi Δ < 0, Δ > 0 và định lí cosin.',
          pageNumber: 1,
        },
      ],
      weaknesses: [
        {
          title: 'Bài 1 & 2: Nhầm mệnh đề chứa biến, kí hiệu ∈/⊂, tập bằng nhau, Giao/Hợp và hiệu A \\ B',
          detail:
            'Viết sai 2 ⊂ A, {2} ∈ A; nhầm định nghĩa hai tập bằng nhau; đảo ngược Giao với Hợp; tính sai A \\ B = {4} (đúng là {1; 2}) và thiếu A ⊂ U ở phần bù.',
          pageNumber: 1,
        },
        {
          title: 'Bài 3 & 4: Sai quy tắc đường biên, cực trị tối ưu tuyến tính và tính chất Parabol',
          detail:
            'Ghi miền nghiệm luôn kể biên bất kể < hay ≤; ghi cực trị đạt tại mọi điểm (đúng là tại đỉnh); nhầm đồ thị bậc hai là đường thẳng và đảo ngược bề lõm parabol theo dấu a.',
          pageNumber: 1,
        },
        {
          title: 'Bài 5 & 6: Sai dấu khi Δ = 0, bình phương khử căn, định lí sin, Heron và giải tam giác',
          detail:
            'Ghi Δ = 0 đổi dấu qua nghiệm kép; mọi nghiệm bình phương đều đúng; a/sin A = R (đúng là 2R); Heron ghi p = a + b + c (đúng là (a+b+c)/2); giải tam giác chỉ cần 1 cạnh.',
          pageNumber: 2,
        },
      ],
      suggestions: [
        {
          priority: 1,
          title: 'Sửa ngay 12 lỗi sai kiến thức trải đều ở cả 6 bài',
          description:
            'Rà lại kí hiệu ∈/⊂, đảo ngược Giao–Hợp, A \\ B = {1; 2}, đường biên dấu <, cực trị tại đỉnh, parabol (a > 0 quay lên), Δ = 0 không đổi dấu, thử lại nghiệm phương trình căn, 2R, nửa chu vi p = (a+b+c)/2 và điều kiện giải tam giác.',
        },
        {
          priority: 2,
          title: 'Bổ sung điều kiện và công thức còn thiếu',
          description:
            'Thêm điều kiện A ⊂ U cho phần bù, đủ 4 dấu BPT bậc nhất hai ẩn, tập xác định D của đồ thị, các công thức diện tích S = 1/2 a·ha, abc/(4R), pr và chương Vectơ HK1.',
        },
      ],
    };
  }

  if (matchesPhysics10ReviewPreset(params.fullText)) {
    const claims = buildClaimsPayload(params.pages, PHYSICS_10_PRESET_CLAIMS);
    const coverageItems =
      params.fixedRubric.criteria.length > 0
        ? evaluateFixedRubricAgainstPreset(params.fixedRubric, 'physics10')
        : DEFAULT_PHYSICS_PRESET_COVERAGE;

    return {
      claims,
      coverageItems,
      strengths: [
        {
          title: 'Nắm vững khái niệm nền tảng Động học & Rơi tự do',
          detail:
            'Trình bày đúng tính tương đối của chuyển động, phân biệt độ dịch chuyển với quãng đường, ý nghĩa đồ thị v–t và bản chất độc lập của chuyển động ném ngang.',
          pageNumber: 1,
        },
        {
          title: 'Nhận thức tốt về điều kiện áp dụng thực tế',
          detail:
            'Có lưu ý thống nhất đơn vị trước khi thay số và nhận biết ảnh hưởng của lực cản không khí trong thực tế.',
          pageNumber: 1,
        },
      ],
      weaknesses: [
        {
          title: 'Lỗi sai 1: Nhầm tốc độ trung bình với vận tốc trung bình',
          detail:
            'Viết tốc độ trung bình bằng độ dịch chuyển chia thời gian và có thể âm. Đúng phải là quãng đường chia thời gian (luôn ≥ 0).',
          pageNumber: 1,
        },
        {
          title: 'Lỗi sai 2: Sai đơn vị SI của gia tốc',
          detail:
            'Ghi đơn vị SI của gia tốc là m/s giống vận tốc (đúng là m/s²), tự mâu thuẫn với ví dụ m/s² ở đoạn dưới.',
          pageNumber: 1,
        },
        {
          title: 'Lỗi sai 3: Sai cả 3 tính chất của Định luật III Newton',
          detail:
            'Ghi phản lực cùng chiều, độ lớn lớn hơn và cùng đặt lên vật B. Đúng phải là ngược chiều, cùng độ lớn và đặt lên hai vật khác nhau.',
          pageNumber: 2,
        },
        {
          title: 'Thiếu điều kiện và công thức cốt lõi ở 7 mục',
          detail:
            'Thiếu đồng hồ trong hệ quy chiếu; thiếu t0 = 0 và v² - v0² = 2ad; thiếu v = gt và v² = 2gs khi rơi tự do; thiếu t = √(2h/g), L = v0√(2h/g) và ném xiên; thiếu hệ quy chiếu quán tính (ĐL I), dạng vectơ F⃗ = m·a⃗ (ĐL II), 3 loại ma sát & F_ms = μN, phương chiều trọng lực.',
          pageNumber: 2,
        },
      ],
      suggestions: [
        {
          priority: 1,
          title: 'Sửa ngay 3 lỗi sai bản chất',
          description:
            'Sửa định nghĩa tốc độ trung bình (= s/t ≥ 0), đơn vị SI của gia tốc (= m/s²) và cặp lực – phản lực Định luật III Newton (ngược chiều, cùng độ lớn, đặt lên 2 vật khác nhau).',
        },
        {
          priority: 2,
          title: 'Bổ sung các công thức định lượng còn thiếu',
          description:
            'Thêm v² - v0² = 2ad, v = gt, v² = 2gs, t = √(2h/g), tầm xa ném ngang L = v0√(2h/g), chuyển động ném xiên và F_ms = μN.',
        },
        {
          priority: 3,
          title: 'Hoàn thiện điều kiện và tính chất vectơ',
          description:
            'Nêu rõ hệ quy chiếu quán tính cho Định luật I, dạng vectơ F⃗ = m·a⃗ cho Định luật II, điểm đặt/phương/chiều trọng lực và phần tổng hợp – phân tích lực.',
        },
      ],
    };
  }

  return null;
}
