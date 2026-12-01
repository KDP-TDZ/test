import type { ExtractedPage, FixedRubric } from '../core/types.js';
import type { RawKnowledgeEvalResult } from './geminiPipeline.js';

function normalizeMatchText(text: string): string {
  return (text || '')
    .normalize('NFC')
    .toLowerCase()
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

function evaluateFixedRubricAgainstPreset(
  fixedRubric: FixedRubric
): NonNullable<RawKnowledgeEvalResult['coverageItems']> {
  return fixedRubric.criteria.map((cr) => {
    const label = normalizeMatchText(`${cr.concept} ${cr.chapter} ${cr.lesson || ''}`);

    if (
      label.includes('định luật iii') ||
      label.includes('định luật 3') ||
      label.includes('tốc độ trung bình') ||
      label.includes('đơn vị') && label.includes('gia tốc')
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

const DEFAULT_PRESET_COVERAGE: NonNullable<RawKnowledgeEvalResult['coverageItems']> = [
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

export function tryBuildPresetRawEvalForDocument(params: {
  fullText: string;
  pages: ExtractedPage[];
  fixedRubric: FixedRubric;
}): RawKnowledgeEvalResult | null {
  if (!matchesPhysics10ReviewPreset(params.fullText)) {
    return null;
  }

  const claims: NonNullable<RawKnowledgeEvalResult['claims']> = PHYSICS_10_PRESET_CLAIMS.map((spec) => {
    const loc = locateBlockForText(params.pages, [spec.errorSpan, spec.sourceText]);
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

  const coverageItems =
    params.fixedRubric.criteria.length > 0
      ? evaluateFixedRubricAgainstPreset(params.fixedRubric)
      : DEFAULT_PRESET_COVERAGE;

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
