import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import {
  firestoreRestDelete,
  firestoreRestGet,
  firestoreRestList,
  firestoreRestSet,
  getAdminAuth,
  invalidateVerifiedTokenCacheForUid,
  PROTECTED_SUPER_ADMIN_EMAILS,
  verifyFirebaseRequest,
  type AuthenticatedUser,
} from './firebaseServer.js';
import {
  checkAiRequestGuard,
  decrementConcurrentJob,
  getAuditLogs,
  getAuthoritativeAiConfigSnapshot,
  getIdempotentResult,
  getUsageStatistics,
  incrementConcurrentJob,
  loadAuthoritativeAiConfig,
  persistUsageSnapshot,
  recordAuditLog,
  recordUsageEvent,
  rollbackAiRequestGuard,
  setIdempotentResult,
  setOneTimeTaskOverride,
  updateAuthoritativeAiConfig,
} from './aiGuardService.js';
import { validateAdminRateLimitPatch } from '../core/rateLimitConfig.js';
import {
  clearCloudflareCredentials,
  clearGroqApiKey,
  clearIteracomputeApiKey,
  clearMistralApiKey,
  evaluateColdStartReadiness,
  getMistralKeyStatus,
  getProviderKeysStatus,
  hydrateSingleKeyForSuperAdmin,
  setCloudflareCredentials,
  setGroqApiKey,
  setIteracomputeApiKey,
  setMistralApiKey,
  testCloudflareCredentials,
  testGroqApiKey,
  testIteracomputeApiKey,
  testMistralApiKey,
} from './singleKeyService.js';
import {
  DocumentExtractionService,
  ExamPipelineService,
  FeedbackAnalysisService,
  FlashcardGenerationService,
  KnowledgeAnalysisService,
  normalizePagesForCanonicalGrading,
  QuizGenerationService,
  SubjectDetectionService,
  TextbookSynthesisService,
  type TokenTelemetry,
} from './geminiPipeline.js';
import {
  ingestReferenceFromDocxBuffer,
  ingestReferenceFromPdfBuffer,
  ingestReferenceFromTextOrJson,
  ingestReferenceFromUrl,
} from './referenceIngestService.js';
import {
  callWithTimeout,
  clearProviderCooldown,
  getProviderHealthSnapshot,
  getRecentExecutionLogs,
  MODEL_CATALOG,
  resolveModelForTask,
  testModelConnectivity,
  type ProviderHealthSnapshotItem,
  type RoutedAttemptTrace,
} from './modelRouter.js';
import {
  callMistralChatCompletion,
  isMistralConfigured,
  MISTRAL_PRIMARY_MODEL,
} from './mistralProvider.js';
import {
  callGroqChatCompletion,
  fetchAvailableGroqChatModels,
  getGroqApiKey,
  isGroqConfigured,
} from './groqProvider.js';
import { callCloudflareChatCompletion, isCloudflareConfigured } from './cloudflareProvider.js';
import {
  callIteracomputeChatCompletion,
  isIteracomputeConfigured,
  ITERACOMPUTE_PRIMARY_MODEL,
} from './iteracomputeProvider.js';
import { clampAdaptiveThresholdChars } from '../core/adaptiveApiPlan.js';
import {
  SUBJECT_LABELS,
  type AiTaskType,
  type ExamBlueprint,
  type ExamDocument,
  type ExamQuestion,
  type ExamType,
  type ExtractedPage,
  type GradeLevel,
  type QuizDifficulty,
  type QuizScope,
  type ReferenceChunk,
  type SubjectId,
} from '../core/types.js';
import {
  buildFileNameSuggestionCacheKey,
  inferGradeAndSubjectFromFileNames,
  inferScopeFromContentHeuristic,
  isGenericCameraFileNames,
  validateUploadFileSize,
} from '../core/uploadBatching.js';
import { repairUtf8Mojibake } from '../core/textEncoding.js';
import { isAllowedCorsOrigin, isValidFirestoreDocId } from '../core/urlSecurity.js';
import {
  attachExperienceRatingsSseClient,
  getExperienceRatingConfig,
  getStoredExperienceRating,
  listStoredExperienceRatings,
  saveStoredExperienceRating,
  setExperienceRatingEnabled,
} from './experienceRatingStore.js';
import type { ExperienceRatingInput } from '../core/experienceRatings.js';

const filenameScopeServerCache = new Map<
  string,
  { suggestedGrade: GradeLevel; suggestedSubject: 'auto' | SubjectId; source: string }
>();

function setBoundedFilenameScopeCache(
  key: string,
  value: { suggestedGrade: GradeLevel; suggestedSubject: 'auto' | SubjectId; source: string }
): void {
  if (filenameScopeServerCache.size >= 200 && !filenameScopeServerCache.has(key)) {
    const firstKey = filenameScopeServerCache.keys().next().value;
    if (firstKey) filenameScopeServerCache.delete(firstKey);
  }
  filenameScopeServerCache.set(key, value);
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
    }
  }
}

const ALLOWED_UPLOAD_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  defParamCharset: 'utf8',
  limits: {
    fileSize: 25 * 1024 * 1024,
    files: 25,
  },
});

function hasValidMagicSignature(buffer: Buffer, mimeType: string): boolean {
  if (buffer.length < 4) return false;
  if (mimeType === 'application/pdf') {
    return buffer.subarray(0, 4).toString('ascii') === '%PDF';
  }
  if (mimeType === 'image/png') {
    return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  }
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/webp') {
    return buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
  }
  return false;
}

async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const authUser = await verifyFirebaseRequest(req);
    if (!authUser.emailVerified) {
      res.status(403).json({
        code: 'EMAIL_NOT_VERIFIED',
        error: 'Vui lòng xác minh địa chỉ email trước khi sử dụng tính năng xử lý tài liệu.',
      });
      return;
    }
    if (authUser.isSuperAdmin) {
      await hydrateSingleKeyForSuperAdmin(authUser.idToken);
    }
    req.authUser = authUser;
    next();
  } catch {
    res.status(401).json({
      code: 'UNAUTHORIZED',
      error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
    });
  }
}

async function requireSuperAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    let authed = false;
    await requireAuth(req, res, () => {
      authed = true;
    });
    if (!authed) return;
    if (!req.authUser?.isSuperAdmin) {
      res.status(403).json({
        code: 'FORBIDDEN_SUPER_ADMIN',
        error: 'Chỉ tài khoản Super Admin được ủy quyền mới có quyền truy cập khu vực quản trị này.',
      });
      return;
    }
    next();
  } catch (err) {
    if (res.headersSent) return;
    res.status(500).json({
      code: 'AUTH_MIDDLEWARE_ERROR',
      error: err instanceof Error ? err.message : 'Lỗi xác thực quyền quản trị.',
    });
  }
}

function mapGeminiErrorResponse(
  err: unknown,
  includeDebug = false
): {
  status: number;
  code: string;
  error: string;
  technicalDetail?: string;
  debug?: {
    activeModel: string;
    configuredProviders: { mistral: boolean; groq: boolean; cloudflare: boolean };
    providerHealth: Record<'mistral' | 'groq' | 'cloudflare', ProviderHealthSnapshotItem>;
    attemptTrace?: RoutedAttemptTrace[];
    recentExecutions: ReturnType<typeof getRecentExecutionLogs>;
    timestamp: string;
  };
} {
  const msg = err instanceof Error ? err.message : String(err);
  const lowerMsg = msg.toLowerCase();
  const attemptTrace =
    err instanceof Error && Array.isArray((err as Error & { attemptTrace?: RoutedAttemptTrace[] }).attemptTrace)
      ? (err as Error & { attemptTrace?: RoutedAttemptTrace[] }).attemptTrace
      : undefined;
  const cfg = getAuthoritativeAiConfigSnapshot();
  const configuredProviders = {
    mistral: isMistralConfigured(),
    groq: isGroqConfigured(),
    cloudflare: isCloudflareConfigured(),
    iteracompute: isIteracomputeConfigured(),
  };
  const providerHealth = getProviderHealthSnapshot();
  const debugExtras = includeDebug
    ? {
        technicalDetail: msg,
        debug: {
          activeModel: cfg.activeModel,
          configuredProviders,
          providerHealth,
          ...(attemptTrace && attemptTrace.length > 0 ? { attemptTrace } : {}),
          recentExecutions: getRecentExecutionLogs().slice(0, 10),
          timestamp: new Date().toISOString(),
        },
      }
    : {};

  if (msg.includes('GRADING_JSON_INVALID')) {
    return {
      status: 502,
      code: 'GRADING_JSON_INVALID',
      error:
        'Phản hồi kiểm định từ AI bị cắt cụt hoặc sai định dạng JSON. Hệ thống đã chặn kết quả rỗng giả để tránh chấm sai — vui lòng bấm Thử lại.',
      ...debugExtras,
    };
  }
  if (msg.includes('STRICT_GRADING_MODEL_UNAVAILABLE')) {
    return {
      status: 503,
      code: 'STRICT_GRADING_MODEL_UNAVAILABLE',
      error:
        'Model chấm điểm cố định đang tạm bận hoặc quá tải. Hệ thống đã khóa không tự ý đổi sang model khác để đảm bảo tính nhất quán điểm số — vui lòng thử lại sau vài giây.',
      ...debugExtras,
    };
  }
  if (msg.includes('vượt quá thời gian chờ') || msg.includes('AbortError') || msg.includes('timed out')) {
    return {
      status: 504,
      code: 'AI_TIMEOUT',
      error: 'AI phản hồi quá thời gian chờ nên hệ thống đã tự động ngắt để bảo vệ kết nối. Vui lòng thử lại.',
      ...debugExtras,
    };
  }
  if (msg.includes('MISTRAL_API_KEY_UNCONFIGURED') || msg.includes('Chưa cấu hình Mistral')) {
    return {
      status: 503,
      code: 'MISTRAL_KEY_MISSING',
      error: includeDebug
        ? 'Chưa có Mistral AI API Key trên máy chủ. Hãy thêm biến môi trường MISTRAL_API_KEY trên Vercel/Render để chạy 24/7 hoặc dán khóa tại Quản trị hệ thống → API Key & Bảo mật.'
        : 'Hệ thống AI vừa khởi động lại và đang chờ cấu hình khóa kết nối. Vui lòng thử lại sau ít phút hoặc báo cho quản trị viên.',
      ...debugExtras,
    };
  }
  if (msg.includes('GROQ_API_KEY_UNCONFIGURED') || msg.includes('Chưa cấu hình Groq API Key')) {
    return {
      status: 503,
      code: 'GROQ_KEY_MISSING',
      error: includeDebug
        ? 'Chưa có Groq API Key trên máy chủ. Hãy thêm biến môi trường GROQ_API_KEY trên Vercel/Render để chạy 24/7 hoặc dán khóa tạm tại Quản trị hệ thống → API Key & Bảo mật.'
        : 'Hệ thống AI vừa khởi động lại và đang chờ cấu hình khóa kết nối. Vui lòng thử lại sau ít phút hoặc báo cho quản trị viên.',
      ...debugExtras,
    };
  }
  if (
    msg.includes('CLOUDFLARE_CREDENTIALS_UNCONFIGURED') ||
    msg.includes('Chưa cấu hình Cloudflare')
  ) {
    return {
      status: 503,
      code: 'CLOUDFLARE_KEY_MISSING',
      error: includeDebug
        ? 'Chưa cấu hình Cloudflare Workers AI. Hãy đặt biến CLOUDFLARE_ACCOUNT_ID và CLOUDFLARE_API_TOKEN trên máy chủ để chạy 24/7 hoặc nhập tại Quản trị hệ thống → API Key & Bảo mật.'
        : 'Hệ thống AI vừa khởi động lại và đang chờ cấu hình khóa kết nối. Vui lòng thử lại sau ít phút hoặc báo cho quản trị viên.',
      ...debugExtras,
    };
  }
  if (
    msg.includes('ITERACOMPUTE_API_KEY_UNCONFIGURED') ||
    msg.includes('Chưa cấu hình ITERACOMPUTE_API_KEY')
  ) {
    return {
      status: 503,
      code: 'ITERACOMPUTE_KEY_MISSING',
      error: includeDebug
        ? 'Chưa có IteraCompute API Key trên máy chủ. Hãy thêm biến môi trường ITERACOMPUTE_API_KEY hoặc dán khóa (ick_live_...) tại Quản trị hệ thống → API Key & Bảo mật.'
        : 'Hệ thống AI vừa khởi động lại và đang chờ cấu hình khóa kết nối. Vui lòng thử lại sau ít phút hoặc báo cho quản trị viên.',
      ...debugExtras,
    };
  }
  if (
    msg.includes('MISTRAL_BILLING_REQUIRED') ||
    msg.includes('HTTP 402') ||
    msg.includes(' 402 ') ||
    lowerMsg.includes('need a subscription') ||
    lowerMsg.includes('payment required')
  ) {
    const hasBackup =
      configuredProviders.groq || configuredProviders.cloudflare || configuredProviders.iteracompute;
    return {
      status: 402,
      code: 'MISTRAL_BILLING_REQUIRED',
      error: includeDebug
        ? hasBackup
          ? 'Mistral báo HTTP 402 (Cần kích hoạt gói Experiment miễn phí hoặc Billing tại console.mistral.ai) và các nhà cung cấp dự phòng hiện chưa phản hồi. Hệ thống đã tạm khoanh vùng Mistral 10 phút.'
          : 'Mistral báo HTTP 402: Key miễn phí của Mistral vẫn bắt buộc vào console.mistral.ai → Billing / Subscription để chọn gói Experiment (miễn phí, xác minh SĐT) hoặc nạp credit. Bạn cũng nên thêm GROQ_API_KEY (miễn phí) để hệ thống tự động dự phòng không gián đoạn.'
        : 'Dịch vụ AI tạm thời không khả dụng do giới hạn tài khoản nhà cung cấp. Vui lòng thử lại sau hoặc báo quản trị viên.',
      ...debugExtras,
    };
  }
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
    return {
      status: 429,
      code: 'PROVIDER_QUOTA_EXCEEDED',
      error: includeDebug
        ? `Dịch vụ AI tạm thời đạt giới hạn lưu lượng (429). Chi tiết: ${msg.slice(0, 180)}`
        : 'Dịch vụ AI tạm thời đạt giới hạn lưu lượng (429). Vui lòng thử lại sau ít phút.',
      ...debugExtras,
    };
  }
  if (msg.includes('NOT_FOUND') || msg.includes('404')) {
    const activeProvidersList =
      [
        configuredProviders.mistral ? 'Mistral AI' : '',
        configuredProviders.groq ? 'Groq' : '',
        configuredProviders.cloudflare ? 'Cloudflare' : '',
      ]
        .filter(Boolean)
        .join(', ') || 'Chưa có khóa nào';
    const hasSecondaryAuthErr =
      msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID') || msg.includes('401') || msg.includes('403');
    return {
      status: 502,
      code: 'MODEL_UNAVAILABLE',
      error: includeDebug
        ? hasSecondaryAuthErr
          ? `Model AI mặc định không khả dụng và nhà cung cấp dự phòng gặp lỗi xác thực/quyền truy cập (Provider: ${activeProvidersList}). Chi tiết: ${msg.slice(0, 480)}`
          : `Không tìm thấy model AI khả dụng trên khóa hiện tại (Provider đã cấu hình: ${activeProvidersList}). Chi tiết kỹ thuật: ${msg.slice(0, 480)}`
        : 'Dịch vụ mô hình AI tạm thời không khả dụng. Vui lòng thử lại sau hoặc báo quản trị viên.',
      ...debugExtras,
    };
  }
  if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED') || msg.includes('403') || msg.includes('401')) {
    return {
      status: 502,
      code: 'PROVIDER_AUTH_ERROR',
      error: includeDebug
        ? `Khóa API AI hiện tại không hợp lệ hoặc không có quyền truy cập model. Chi tiết: ${msg.slice(0, 480)}`
        : 'Dịch vụ AI gặp lỗi cấu hình xác thực. Vui lòng liên hệ quản trị viên.',
      ...debugExtras,
    };
  }
  return {
    status: 500,
    code: 'AI_PROCESSING_ERROR',
    error: includeDebug
      ? `Không thể hoàn tất xử lý tài liệu: ${msg.slice(0, 260)}`
      : 'Không thể hoàn tất xử lý tài liệu do lỗi máy chủ tạm thời. Vui lòng thử lại.',
    ...debugExtras,
  };
}

export function createApiApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');

  // Baseline HTTP security headers applied BEFORE body parsers so even 400/413 parser errors carry headers
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy-Report-Only',
      "default-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-src 'self' https://*.firebaseapp.com https://apis.google.com https://accounts.google.com; script-src 'self' 'unsafe-inline' https://apis.google.com https://*.firebaseapp.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; worker-src 'self' blob:; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com"
    );
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
    if (req.secure || forwardedProto === 'https' || process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  app.use(express.json({ limit: '15mb' }));

  const envAllowedOrigins = (process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  // Strict dynamic CORS: permits same-origin requests or explicitly allowlisted origins (never reflects arbitrary origins or '*')
  app.use(async (req, res, next) => {
    try {
      const origin = req.headers.origin;
      if (origin) {
        const cfg = await loadAuthoritativeAiConfig();
        const combined = Array.from(
          new Set([...envAllowedOrigins, ...(cfg.allowedOrigins || [])].map((o) => o.trim()).filter(Boolean))
        );
        const requestHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
        if (isAllowedCorsOrigin(origin, requestHost, combined)) {
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Vary', 'Origin');
          res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
        }
      }
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    } catch (err) {
      console.warn('CORS middleware fallback:', err);
    }
    next();
  });

  app.get(['/api', '/api/index', '/api/health'], (_req, res) => {
    res.json({ ok: true, service: 'StudyCheck AI Backend', timestamp: new Date().toISOString() });
  });

  app.get('/api/system/status', async (req, res) => {
    try {
      let token: string | undefined;
      const authHeader = req.headers.authorization;
      if (authHeader?.startsWith('Bearer ')) {
        token = authHeader.slice(7).trim();
      }
      const forceRefresh = req.query.force === '1' || req.query.force === 'true';
      const cfg = await loadAuthoritativeAiConfig(token, forceRefresh);
      res.json({
        enabled: cfg.enabled,
        maintenanceMessage: cfg.maintenanceMessage,
        disabledReason: cfg.disabledReason,
        rateLimitConfig: cfg.rateLimitConfig,
        adaptiveLongTextThresholdChars: cfg.adaptiveLongTextThresholdChars,
        configVersion: cfg.configVersion,
        updatedAt: cfg.updatedAt,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Không thể đọc trạng thái hệ thống.' });
    }
  });

  app.post('/api/auth/session', async (req, res) => {
    try {
      const authUser = await verifyFirebaseRequest(req);
      if (authUser.isSuperAdmin && authUser.emailVerified) {
        await hydrateSingleKeyForSuperAdmin(authUser.idToken);
      }
      res.json({
        uid: authUser.uid,
        email: authUser.email,
        emailVerified: authUser.emailVerified,
        isSuperAdmin: authUser.isSuperAdmin,
      });
    } catch {
      res.status(401).json({ error: 'Invalid Firebase ID token' });
    }
  });

  app.post('/api/ai/suggest-from-filename', requireAuth, async (req, res) => {
    const user = req.authUser!;
    const tokens: TokenTelemetry = { promptTokens: 0, candidateTokens: 0, totalTokens: 0 };
    try {
      const rawNames = Array.isArray(req.body?.fileNames) ? req.body.fileNames : [];
      const fileNames: string[] = rawNames
        .map((n: unknown) => (typeof n === 'string' ? n.trim() : ''))
        .filter((n: string) => n.length > 0)
        .slice(0, 25);
      const fallbackGrade: GradeLevel =
        req.body?.defaultGrade === '11' || req.body?.defaultGrade === '12'
          ? req.body.defaultGrade
          : '10';

      if (fileNames.length === 0) {
        res.json({
          suggestedGrade: fallbackGrade,
          suggestedSubject: 'auto',
          source: 'empty',
        });
        return;
      }

      const cacheKey = buildFileNameSuggestionCacheKey(fileNames, fallbackGrade);
      const cached = filenameScopeServerCache.get(cacheKey);
      if (cached) {
        res.json({ ...cached, source: 'cache' });
        return;
      }

      const heuristic = inferGradeAndSubjectFromFileNames(fileNames);
      if (heuristic.confidence === 'high' && heuristic.grade && heuristic.subject) {
        const result = {
          suggestedGrade: heuristic.grade,
          suggestedSubject: heuristic.subject,
          source: 'heuristic',
        };
        setBoundedFilenameScopeCache(cacheKey, result);
        res.json(result);
        return;
      }

      if (isGenericCameraFileNames(fileNames)) {
        const result = {
          suggestedGrade: heuristic.grade || fallbackGrade,
          suggestedSubject: (heuristic.subject || 'auto') as 'auto' | SubjectId,
          source: 'generic_filename',
        };
        setBoundedFilenameScopeCache(cacheKey, result);
        res.json(result);
        return;
      }

      const meaningfulText = fileNames
        .map((name) => name.replace(/\.[^.]+$/, '').replace(/[_\-.]+/g, ' ').trim())
        .join(', ');

      const guard = await checkAiRequestGuard({
        uid: user.uid,
        email: user.email,
        idToken: user.idToken,
        requestType: 'detect',
      });
      if (!guard.allowed) {
        res.json({
          suggestedGrade: heuristic.grade || fallbackGrade,
          suggestedSubject: heuristic.subject || 'auto',
          source: 'heuristic_rate_limited',
        });
        return;
      }

      const aiScope = await SubjectDetectionService.detectScope(
        `Tên tệp tài liệu học tập THPT: ${meaningfulText}`,
        tokens,
        { config: guard.config, idToken: user.idToken }
      );

      const finalResult: {
        suggestedGrade: GradeLevel;
        suggestedSubject: 'auto' | SubjectId;
        source: string;
      } = {
        suggestedGrade: heuristic.grade || aiScope.suggestedGrade || fallbackGrade,
        suggestedSubject:
          heuristic.subject ||
          (aiScope.suggestedSubject && aiScope.suggestedSubject !== 'khac'
            ? aiScope.suggestedSubject
            : 'auto'),
        source: 'ai',
      };

      setBoundedFilenameScopeCache(cacheKey, finalResult);

      res.json(finalResult);
    } catch {
      const rawNames = Array.isArray(req.body?.fileNames) ? req.body.fileNames : [];
      const heuristic = inferGradeAndSubjectFromFileNames(
        rawNames.filter((n: unknown): n is string => typeof n === 'string')
      );
      res.json({
        suggestedGrade: heuristic.grade || '10',
        suggestedSubject: heuristic.subject || 'auto',
        source: 'heuristic_fallback',
      });
    }
  });

  app.post('/api/ai/extract', requireAuth, upload.array('files', 25), async (req, res) => {
    const user = req.authUser!;
    const tokens: TokenTelemetry = { promptTokens: 0, candidateTokens: 0, totalTokens: 0 };
    let guardPassed = false;
    try {
      const uploadedFiles = ((req.files as Express.Multer.File[]) || []).map((f) => ({
        ...f,
        originalname: repairUtf8Mojibake(f.originalname),
      }));
      if (uploadedFiles.length === 0) {
        res.status(400).json({ error: 'Vui lòng chọn ít nhất một tài liệu hợp lệ.' });
        return;
      }

      const preCfg = await loadAuthoritativeAiConfig(user.idToken);
      const adminMaxFileMb = preCfg.rateLimitConfig.maximumFileSizeMb;
      for (const f of uploadedFiles) {
        if (!ALLOWED_UPLOAD_MIMES.has(f.mimetype)) {
          res.status(400).json({
            error: `Định dạng file "${f.originalname}" (${f.mimetype}) không được hỗ trợ. Chỉ chấp nhận PDF, DOCX, JPG, PNG, WEBP.`,
          });
          return;
        }
        const sizeCheck = validateUploadFileSize(
          { name: f.originalname, size: f.size, type: f.mimetype },
          adminMaxFileMb
        );
        if (!sizeCheck.ok) {
          res.status(413).json({
            code: 'PAYLOAD_TOO_LARGE',
            error: sizeCheck.error,
          });
          return;
        }
        if (!hasValidMagicSignature(f.buffer, f.mimetype)) {
          res.status(400).json({
            error: `File "${f.originalname}" có chữ ký nhị phân không khớp định dạng khai báo hoặc bị hỏng.`,
          });
          return;
        }
      }

      const guard = await checkAiRequestGuard({
        uid: user.uid,
        email: user.email,
        idToken: user.idToken,
        requestType: 'ocr',
      });
      if (!guard.allowed) {
        res.status(guard.httpStatus || 503).json({ code: guard.code, error: guard.message });
        return;
      }
      guardPassed = true;

      const bodyParams = (req.body || {}) as Record<string, string | undefined>;
      const pageOffset = Math.max(0, Number(bodyParams.pageOffset) || 0);
      const skipScope = bodyParams.skipScope === 'true';
      const previousText = (bodyParams.previousText || '').trim();
      const presetGrade: GradeLevel =
        bodyParams.presetGrade === '11' || bodyParams.presetGrade === '12'
          ? bodyParams.presetGrade
          : '10';
      const rawPresetSubject = (bodyParams.presetSubject || '').trim();
      const presetSubject: SubjectId =
        rawPresetSubject && rawPresetSubject in SUBJECT_LABELS
          ? (rawPresetSubject as SubjectId)
          : 'khac';

      const pages: ExtractedPage[] = [];
      const first = uploadedFiles[0];
      const pendingImages: Array<{ buffer: Buffer; mimeType: string; originalName: string }> = [];

      const flushPendingImages = async (): Promise<void> => {
        if (pendingImages.length === 0) return;
        const batch = pendingImages.splice(0, pendingImages.length);
        const extractedImgs = await DocumentExtractionService.extractFromImageBuffers(
          batch,
          tokens,
          {
            config: guard.config,
            idToken: user.idToken,
            pageOffset: pageOffset + pages.length,
          }
        );
        pages.push(...extractedImgs);
      };

      for (const file of uploadedFiles) {
        if (file.mimetype === 'application/pdf') {
          await flushPendingImages();
          const pdfPages = await DocumentExtractionService.extractFromPdfBuffer(file.buffer, tokens, {
            config: guard.config,
            idToken: user.idToken,
          });
          const baseOffset = pageOffset + pages.length;
          for (let i = 0; i < pdfPages.length; i += 1) {
            const pageNum = baseOffset + i + 1;
            const p = pdfPages[i];
            pages.push({
              ...p,
              pageNumber: pageNum,
              blocks: p.blocks.map((b, bIdx) => ({
                ...b,
                blockId: `p${pageNum}_b${bIdx + 1}`,
                pageNumber: pageNum,
              })),
            });
          }
        } else if (
          file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        ) {
          await flushPendingImages();
          const docxPages = await DocumentExtractionService.extractFromDocxBuffer(file.buffer);
          const baseOffset = pageOffset + pages.length;
          for (let i = 0; i < docxPages.length; i += 1) {
            const pageNum = baseOffset + i + 1;
            const p = docxPages[i];
            pages.push({
              ...p,
              pageNumber: pageNum,
              blocks: p.blocks.map((b, bIdx) => ({
                ...b,
                blockId: `p${pageNum}_b${bIdx + 1}`,
                pageNumber: pageNum,
              })),
            });
          }
        } else {
          pendingImages.push({
            buffer: file.buffer,
            mimeType: file.mimetype,
            originalName: file.originalname,
          });
        }
      }
      await flushPendingImages();

      if (pages.length + pageOffset > guard.config.rateLimitConfig.maximumPagesPerAnalysis) {
        res.status(400).json({
          error: `Tài liệu có ${pages.length + pageOffset} trang, vượt quá giới hạn ${guard.config.rateLimitConfig.maximumPagesPerAnalysis} trang cho mỗi lần phân tích.`,
        });
        return;
      }

      const unreadablePages = pages
        .filter((p) => {
          const clean = (p.rawText || '').replace(/\[KHÔNG NHÌN RÕ\]/gi, '').trim();
          return !clean || p.ocrAverageConfidence < 0.55 || /\[KHÔNG NHÌN RÕ\]/i.test(p.rawText || '');
        })
        .map((p) => p.pageNumber);

      const totalReadableChars = pages
        .map((p) => (p.rawText || '').replace(/\[KHÔNG NHÌN RÕ\]/gi, '').trim())
        .join('').length;

      if (pages.length > 0 && totalReadableChars < 5) {
        res.status(422).json({
          error:
            'Không thể nhìn rõ nội dung trong tệp/ảnh vừa tải lên (ảnh bị mờ, thiếu sáng, bị che khuất hoặc không có chữ). Hệ thống không tự đoán nội dung — vui lòng chụp ảnh rõ nét hơn và tải lại.',
          unreadablePages,
        });
        return;
      }

      const combinedForScope = [previousText, ...pages.map((p) => p.rawText)].filter(Boolean).join('\n');
      const heuristicScope = inferGradeAndSubjectFromFileNames([first.originalname]);
      const contentHeuristic = inferScopeFromContentHeuristic(combinedForScope, first.originalname);
      const fallbackScopeSuggestion = {
        suggestedGrade: presetGrade || heuristicScope.grade || contentHeuristic.suggestedGrade || '10',
        suggestedSubject:
          presetSubject !== 'khac'
            ? presetSubject
            : heuristicScope.subject || contentHeuristic.suggestedSubject || 'khac',
        suggestedChapters: contentHeuristic.suggestedChapters,
        suggestedTitle: first.originalname.replace(/\.[^.]+$/, '') || contentHeuristic.suggestedTitle,
      };

      let scopeSuggestion = fallbackScopeSuggestion;
      // Speed optimization: only invoke extra AI scope detection if heuristic/preset could not identify the subject
      if (
        !skipScope &&
        fallbackScopeSuggestion.suggestedSubject === 'khac' &&
        combinedForScope.trim().length > 15
      ) {
        try {
          scopeSuggestion = await callWithTimeout(
            () =>
              SubjectDetectionService.detectScope(combinedForScope, tokens, {
                config: guard.config,
                idToken: user.idToken,
              }),
            4_500
          );
        } catch (scopeErr) {
          console.warn('Non-fatal scope detection fallback during /api/ai/extract:', scopeErr);
        }
      }

      recordUsageEvent({
        uid: user.uid,
        email: user.email,
        requestType: 'ocr',
        outcome: 'success',
        promptTokens: tokens.promptTokens,
        candidateTokens: tokens.candidateTokens,
        totalTokens: tokens.totalTokens,
      });
      void persistUsageSnapshot(user.idToken, user.isSuperAdmin, user.uid);

      res.json({ pages, scopeSuggestion, unreadablePages, tokenUsage: tokens });
    } catch (err) {
      if (guardPassed) {
        rollbackAiRequestGuard(user.uid, 'ocr');
      }
      const mapped = mapGeminiErrorResponse(err, user.isSuperAdmin);
      recordUsageEvent({
        uid: user.uid,
        email: user.email,
        requestType: 'ocr',
        outcome: 'failed',
        providerError: mapped.status >= 500,
        quotaBlocked: mapped.status === 429,
      });
      res.status(mapped.status).json(mapped);
    }
  });

  app.post('/api/ai/analyze', requireAuth, async (req, res) => {
    const user = req.authUser!;
    const {
      idempotencyKey,
      pages,
      grade,
      subject,
      textbookReferenceId,
      textbookTitle,
      selectedChapters,
      scope,
      referenceChunks,
      enableWebGrounding,
      strictModelLock,
      ocrConfirmed,
      ocrTextHash,
    } = req.body as {
      idempotencyKey?: string;
      pages: ExtractedPage[];
      grade: GradeLevel;
      subject: SubjectId;
      textbookReferenceId?: string;
      textbookTitle?: string;
      selectedChapters?: string[];
      scope?: string;
      referenceChunks?: ReferenceChunk[];
      enableWebGrounding?: boolean;
      strictModelLock?: boolean;
      ocrConfirmed?: boolean;
      ocrTextHash?: string;
    };

    if (!Array.isArray(pages) || pages.length === 0) {
      res.status(400).json({ error: 'Thiếu dữ liệu trang tài liệu đã xác nhận OCR.' });
      return;
    }

    const canonicalPages = normalizePagesForCanonicalGrading(pages);
    let jobStarted = false;
    let guardPassed = false;
    const tokens: TokenTelemetry = { promptTokens: 0, candidateTokens: 0, totalTokens: 0 };

    try {
      const preCfg = await loadAuthoritativeAiConfig(user.idToken);
      if (!preCfg.enabled) {
        recordUsageEvent({
          uid: user.uid,
          email: user.email,
          requestType: 'analysis',
          outcome: 'blocked',
          quotaBlocked: false,
        });
        res.status(503).json({
          code: 'AI_SERVICE_DISABLED',
          error:
            preCfg.maintenanceMessage ||
            'StudyCheck AI đang tạm ngừng xử lý AI. Những tài liệu và kết quả đã lưu vẫn có thể được truy cập bình thường.',
        });
        return;
      }

      if (pages.length > preCfg.rateLimitConfig.maximumPagesPerAnalysis) {
        res.status(400).json({
          error: `Số trang (${pages.length}) vượt quá giới hạn tối đa (${preCfg.rateLimitConfig.maximumPagesPerAnalysis}).`,
        });
        return;
      }

      const canonicalDocSignature = crypto
        .createHash('sha256')
        .update(
          JSON.stringify({
            rev: 'v4.7_fast_3tier_budget',
            configVersion: preCfg.configVersion || 1,
            activeModel: preCfg.activeModel || '',
            adaptiveThreshold: preCfg.adaptiveLongTextThresholdChars || 1500,
            enableWebGrounding: enableWebGrounding === true,
            strictModelLock: strictModelLock === true,
            pages: canonicalPages.map((p) => ({
              pageNumber: p.pageNumber,
              rawText: p.rawText,
              blocks: p.blocks.map((b) => ({
                blockId: b.blockId,
                text: b.extractedText,
                lowConf: b.confidence < 0.65 ? b.confidence : 0.96,
              })),
            })),
            grade: grade || '10',
            subject: subject || 'khac',
            textbookReferenceId: (textbookReferenceId || '').trim(),
            selectedChapters: Array.from(
              new Set(
                (selectedChapters || []).map((c) => (c || '').trim().normalize('NFC')).filter(Boolean)
              )
            ).sort(),
            scope: (scope || '').trim().normalize('NFC'),
            chunkIds: (referenceChunks || []).map((c) => c.chunkId).sort(),
          }),
          'utf8'
        )
        .digest('hex')
        .slice(0, 32);
      const canonicalAnalyzeCacheKey = `global:analyze:${canonicalDocSignature}`;
      const scopedUserIdempotencyKey = idempotencyKey
        ? `${user.uid}:analyze:${idempotencyKey}:${canonicalDocSignature.slice(0, 12)}`
        : '';

      const hasOneTimeOverride = Boolean(
        preCfg.taskModels?.knowledge_analysis?.oneTimeOverrideModel
      );
      if (!hasOneTimeOverride && scopedUserIdempotencyKey) {
        const userCached = getIdempotentResult(scopedUserIdempotencyKey);
        if (userCached) {
          res.json(userCached);
          return;
        }
      }

      const guard = await checkAiRequestGuard({
        uid: user.uid,
        email: user.email,
        idToken: user.idToken,
        requestType: 'analysis',
      });
      if (!guard.allowed) {
        res.status(guard.httpStatus || 503).json({ code: guard.code, error: guard.message });
        return;
      }
      guardPassed = true;

      if (!hasOneTimeOverride) {
        const canonicalCached = getIdempotentResult(canonicalAnalyzeCacheKey) as
          | Record<string, unknown>
          | undefined;
        if (canonicalCached) {
          rollbackAiRequestGuard(user.uid, 'analysis');
          guardPassed = false;
          if (scopedUserIdempotencyKey) {
            setIdempotentResult(scopedUserIdempotencyKey, canonicalCached);
          }
          res.json(canonicalCached);
          return;
        }
      }

      incrementConcurrentJob(user.uid);
      jobStarted = true;
      const result = await KnowledgeAnalysisService.runFullVerification({
        pages: canonicalPages,
        grade: grade || '10',
        subject: subject || 'khac',
        textbookReferenceId: textbookReferenceId || '',
        textbookTitle: textbookTitle || '',
        selectedChapters: selectedChapters || [],
        scope: scope || '',
        referenceChunks: referenceChunks || [],
        enableWebGrounding: enableWebGrounding === true,
        strictModelLock: strictModelLock === true,
        ocrConfirmed: ocrConfirmed === true,
        ...(typeof ocrTextHash === 'string' && ocrTextHash.trim()
          ? { ocrTextHash: ocrTextHash.trim().slice(0, 64) }
          : {}),
        tokensOut: tokens,
        config: guard.config,
        idToken: user.idToken,
      });

      const payload = { ...result, tokenUsage: tokens };
      const adaptiveAudit = result.gradingAudit?.adaptiveApiPlan;
      const wasDegradedDualGrading = Boolean(
        adaptiveAudit &&
          adaptiveAudit.gradeApiCount === 2 &&
          (adaptiveAudit.gradeModels?.length ?? 0) < 2
      );
      if (scopedUserIdempotencyKey && !wasDegradedDualGrading) {
        setIdempotentResult(scopedUserIdempotencyKey, payload);
      }
      if (!result.gradingAudit?.usedOverride && !wasDegradedDualGrading) {
        setIdempotentResult(canonicalAnalyzeCacheKey, payload);
      }

      recordUsageEvent({
        uid: user.uid,
        email: user.email,
        requestType: 'analysis',
        outcome: 'success',
        webGrounded: result.usedWebGrounding,
        promptTokens: tokens.promptTokens,
        candidateTokens: tokens.candidateTokens,
        totalTokens: tokens.totalTokens,
      });
      void persistUsageSnapshot(user.idToken, user.isSuperAdmin, user.uid);

      res.json(payload);
    } catch (err) {
      if (guardPassed) {
        rollbackAiRequestGuard(user.uid, 'analysis');
      }
      const mapped = mapGeminiErrorResponse(err, user.isSuperAdmin);
      recordUsageEvent({
        uid: user.uid,
        email: user.email,
        requestType: 'analysis',
        outcome: 'failed',
        providerError: mapped.status >= 500,
        quotaBlocked: mapped.status === 429,
      });
      void persistUsageSnapshot(user.idToken, user.isSuperAdmin, user.uid);
      res.status(mapped.status).json(mapped);
    } finally {
      if (jobStarted) {
        decrementConcurrentJob(user.uid);
      }
    }
  });

  app.post('/api/ai/quiz', requireAuth, async (req, res) => {
    const user = req.authUser!;
    const {
      idempotencyKey,
      subject,
      grade,
      textbookTitle,
      claims,
      coverageItems,
      referenceChunks,
      count,
      difficulty,
      scope,
      chapterFilter,
      advancedEnabled,
      advancedCount,
    } = req.body as {
      idempotencyKey?: string;
      subject: SubjectId;
      grade: GradeLevel;
      textbookTitle: string;
      claims: Parameters<typeof QuizGenerationService.generateQuiz>[0]['claims'];
      coverageItems: Parameters<typeof QuizGenerationService.generateQuiz>[0]['coverageItems'];
      referenceChunks?: ReferenceChunk[];
      count: number;
      difficulty: QuizDifficulty;
      scope: QuizScope;
      chapterFilter?: string;
      advancedEnabled?: boolean;
      advancedCount?: number;
    };

    const quizSysConfig = getAuthoritativeAiConfigSnapshot();
    if (!quizSysConfig.enabled) {
      res.status(503).json({
        code: 'AI_SERVICE_DISABLED',
        error: quizSysConfig.maintenanceMessage || 'Dịch vụ AI tạm ngừng để bảo trì.',
      });
      return;
    }

    if (idempotencyKey) {
      const cached = getIdempotentResult(`${user.uid}:quiz:${idempotencyKey}`);
      if (cached) {
        res.json(cached);
        return;
      }
    }

    const safeCount = Math.min(20, Math.max(5, Number(count) || 5));
    const safeAdvancedCount = advancedEnabled ? Math.min(6, Math.max(1, Number(advancedCount) || 2)) : 0;
    const tokens: TokenTelemetry = { promptTokens: 0, candidateTokens: 0, totalTokens: 0 };
    let guardPassed = false;

    try {
      const guard = await checkAiRequestGuard({
        uid: user.uid,
        email: user.email,
        idToken: user.idToken,
        requestType: 'quiz',
      });
      if (!guard.allowed) {
        res.status(guard.httpStatus || 503).json({ code: guard.code, error: guard.message });
        return;
      }
      guardPassed = true;

      const generated = await QuizGenerationService.generateQuiz({
        subject,
        grade,
        textbookTitle,
        claims: claims || [],
        coverageItems: coverageItems || [],
        referenceChunks: referenceChunks || [],
        count: safeCount,
        difficulty: difficulty || 'mixed',
        scope: scope || 'all',
        chapterFilter,
        advancedEnabled: Boolean(advancedEnabled),
        advancedCount: safeAdvancedCount,
        tokensOut: tokens,
        config: guard.config,
        idToken: user.idToken,
      });

      const payload = { ...generated, tokenUsage: tokens };
      if (idempotencyKey) {
        setIdempotentResult(`${user.uid}:quiz:${idempotencyKey}`, payload);
      }

      recordUsageEvent({
        uid: user.uid,
        email: user.email,
        requestType: 'quiz',
        outcome: 'success',
        promptTokens: tokens.promptTokens,
        candidateTokens: tokens.candidateTokens,
        totalTokens: tokens.totalTokens,
      });
      void persistUsageSnapshot(user.idToken, user.isSuperAdmin, user.uid);

      res.json(payload);
    } catch (err) {
      if (guardPassed) {
        rollbackAiRequestGuard(user.uid, 'quiz');
      }
      const mapped = mapGeminiErrorResponse(err, user.isSuperAdmin);
      recordUsageEvent({
        uid: user.uid,
        email: user.email,
        requestType: 'quiz',
        outcome: 'failed',
        providerError: mapped.status >= 500,
        quotaBlocked: mapped.status === 429,
      });
      void persistUsageSnapshot(user.idToken, user.isSuperAdmin, user.uid);
      res.status(mapped.status).json(mapped);
    }
  });

  app.post('/api/ai/flashcards', requireAuth, async (req, res) => {
    const user = req.authUser!;
    const { subject, grade, textbookTitle, claims, coverageItems, count } = (req.body || {}) as {
      subject: SubjectId;
      grade: GradeLevel;
      textbookTitle: string;
      claims: Parameters<typeof FlashcardGenerationService.generateFromAnalysis>[0]['claims'];
      coverageItems: Parameters<typeof FlashcardGenerationService.generateFromAnalysis>[0]['coverageItems'];
      count?: number;
    };
    const tokens: TokenTelemetry = { promptTokens: 0, candidateTokens: 0, totalTokens: 0 };
    let guardPassed = false;

    try {
      const guard = await checkAiRequestGuard({
        uid: user.uid,
        email: user.email,
        idToken: user.idToken,
        requestType: 'quiz',
      });
      if (!guard.allowed) {
        res.status(guard.httpStatus || 503).json({ code: guard.code, error: guard.message });
        return;
      }
      guardPassed = true;

      const cards = await FlashcardGenerationService.generateFromAnalysis({
        ownerUid: user.uid,
        subject: subject || 'khac',
        grade: grade || '10',
        textbookTitle: textbookTitle || 'SGK chuẩn',
        claims: claims || [],
        coverageItems: coverageItems || [],
        count: count || 6,
        tokensOut: tokens,
        config: guard.config,
        idToken: user.idToken,
      });
      recordUsageEvent({
        uid: user.uid,
        email: user.email,
        requestType: 'quiz',
        outcome: 'success',
        promptTokens: tokens.promptTokens,
        candidateTokens: tokens.candidateTokens,
        totalTokens: tokens.totalTokens,
      });
      void persistUsageSnapshot(user.idToken, user.isSuperAdmin, user.uid);
      res.json({ cards, tokenUsage: tokens });
    } catch (err) {
      if (guardPassed) {
        rollbackAiRequestGuard(user.uid, 'quiz');
      }
      const mapped = mapGeminiErrorResponse(err, user.isSuperAdmin);
      recordUsageEvent({
        uid: user.uid,
        email: user.email,
        requestType: 'quiz',
        outcome: 'failed',
        providerError: mapped.status >= 500,
        quotaBlocked: mapped.status === 429,
      });
      void persistUsageSnapshot(user.idToken, user.isSuperAdmin, user.uid);
      res.status(mapped.status).json(mapped);
    }
  });

  app.post('/api/feedback/classify', requireAuth, async (req, res) => {
    const user = req.authUser!;
    const { targetType, category, note } = (req.body || {}) as {
      targetType?: string;
      category?: string;
      note?: string;
    };
    const tokens: TokenTelemetry = { promptTokens: 0, candidateTokens: 0, totalTokens: 0 };
    try {
      const guard = await checkAiRequestGuard({
        uid: user.uid,
        email: user.email,
        idToken: user.idToken,
        requestType: 'detect',
      });
      if (!guard.allowed) {
        res.status(guard.httpStatus || 429).json({ code: guard.code, error: guard.message });
        return;
      }
      const safeTargetType =
        targetType === 'claim' || targetType === 'quiz_question' || targetType === 'exam_question'
          ? targetType
          : 'claim';
      const classification = await FeedbackAnalysisService.classifyFeedback({
        targetType: safeTargetType,
        category: typeof category === 'string' ? category.slice(0, 120) : '',
        note: typeof note === 'string' ? note.slice(0, 1500) : '',
        tokensOut: tokens,
        config: guard.config,
        idToken: user.idToken,
      });
      res.json({ classification });
    } catch {
      res.json({ classification: 'Cần Admin đối chiếu thêm với tài liệu nguồn.' });
    }
  });

  // --- Super Admin Endpoints ---
  app.get('/api/admin/overview', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const [config, usageStats, auditLogs, mistralStatus, providerKeys] = await Promise.all([
        loadAuthoritativeAiConfig(user.idToken, true),
        getUsageStatistics(user.idToken).catch(() => ({
          today: {
            date: new Date().toISOString().slice(0, 10),
            requestCount: 0,
            successfulCount: 0,
            failedCount: 0,
            blockedCount: 0,
            analysisCount: 0,
            quizGenerationCount: 0,
            ocrCount: 0,
            webGroundedCount: 0,
            actualPromptTokens: 0,
            actualCandidateTokens: 0,
            actualTotalTokens: 0,
            quotaExceededEvents: 0,
            providerErrorEvents: 0,
            updatedAt: new Date().toISOString(),
          },
          dailySeries: [],
          perUserToday: [],
        })),
        getAuditLogs(user.idToken).catch(() => []),
        getMistralKeyStatus(user.idToken).catch(() => ({
          configured: false,
          source: 'none' as const,
          maskedKey: '',
          label: '',
          hasEnvFallbackKey: false,
          lastTestStatus: 'Untested' as const,
        })),
        getProviderKeysStatus(user.idToken).catch(() => ({
          mistral: {
            configured: false,
            source: 'none' as const,
            maskedKey: '',
            label: '',
            hasEnvFallbackKey: false,
            lastTestStatus: 'Untested' as const,
          },
          groq: {
            configured: false,
            source: 'none' as const,
            maskedKey: '',
            label: '',
            hasEnvFallbackKey: false,
            lastTestStatus: 'Untested' as const,
          },
          cloudflare: {
            configured: false,
            source: 'none' as const,
            maskedAccountId: '',
            maskedKey: '',
            label: '',
            hasEnvFallbackKey: false,
            lastTestStatus: 'Untested' as const,
          },
          iteracompute: {
            configured: false,
            source: 'none' as const,
            maskedKey: '',
            label: '',
            hasEnvFallbackKey: false,
            lastTestStatus: 'Untested' as const,
          },
        })),
      ]);
      res.json({
        config: {
          ...config,
          experienceRatingEnabled: getExperienceRatingConfig().enabled,
        },
        experienceRatingConfig: getExperienceRatingConfig(),
        experienceRatingCount: listStoredExperienceRatings().length,
        usageStats,
        auditLogs,
        singleKeyStatus: mistralStatus,
        providerKeys,
        coldStartReadiness: evaluateColdStartReadiness(config.activeModel),
        mistralConfigured: isMistralConfigured(),
        groqConfigured: isGroqConfigured(),
        cloudflareConfigured: isCloudflareConfigured(),
        iteracomputeConfigured: isIteracomputeConfigured(),
        executionLogs: getRecentExecutionLogs(),
        modelCatalog: MODEL_CATALOG,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Không tải được dữ liệu tổng quan quản trị.' });
    }
  });

  app.patch('/api/admin/ai-service', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const {
        enabled,
        disabledReason,
        maintenanceMessage,
        rateLimitConfig,
        activeModel,
        allowedOrigins,
        taskModels,
        adaptiveLongTextThresholdChars,
        experienceRatingEnabled,
      } = req.body || {};
      let validatedRateLimitConfig: typeof rateLimitConfig | undefined;
      if (rateLimitConfig !== undefined) {
        const currentCfg = await loadAuthoritativeAiConfig(user.idToken, true);
        const validation = validateAdminRateLimitPatch(rateLimitConfig, currentCfg.rateLimitConfig);
        if (!validation.ok) {
          res.status(400).json({ error: validation.error });
          return;
        }
        validatedRateLimitConfig = validation.value;
      }
      const parsedThreshold =
        adaptiveLongTextThresholdChars !== undefined && adaptiveLongTextThresholdChars !== null
          ? clampAdaptiveThresholdChars(adaptiveLongTextThresholdChars)
          : undefined;
      const updated = await updateAuthoritativeAiConfig(
        {
          ...(typeof enabled === 'boolean' ? { enabled } : {}),
          ...(typeof disabledReason === 'string' ? { disabledReason: disabledReason.slice(0, 300) } : {}),
          ...(typeof maintenanceMessage === 'string'
            ? { maintenanceMessage: maintenanceMessage.slice(0, 400) }
            : {}),
          ...(validatedRateLimitConfig ? { rateLimitConfig: validatedRateLimitConfig } : {}),
          ...(typeof activeModel === 'string' ? { activeModel } : {}),
          ...(Array.isArray(allowedOrigins) ? { allowedOrigins } : {}),
          ...(taskModels && typeof taskModels === 'object' ? { taskModels } : {}),
          ...(parsedThreshold !== undefined ? { adaptiveLongTextThresholdChars: parsedThreshold } : {}),
          ...(typeof experienceRatingEnabled === 'boolean' ? { experienceRatingEnabled } : {}),
        },
        user.uid,
        user.email,
        user.idToken
      );
      res.json({
        config: updated,
        experienceRatingConfig: getExperienceRatingConfig(),
        coldStartReadiness: evaluateColdStartReadiness(updated.activeModel),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Không thể cập nhật cấu hình dịch vụ AI.' });
    }
  });

  app.patch('/api/admin/experience-ratings/config', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const { enabled } = (req.body || {}) as { enabled?: unknown };
      if (typeof enabled !== 'boolean') {
        res.status(400).json({ error: 'Giá trị enabled phải là boolean (true/false).' });
        return;
      }
      const ratingConfig = setExperienceRatingEnabled(enabled, user.email);
      await updateAuthoritativeAiConfig(
        { experienceRatingEnabled: enabled },
        user.uid,
        user.email,
        user.idToken
      );
      res.json({
        config: ratingConfig,
        totalRatings: listStoredExperienceRatings().length,
      });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Không thể cập nhật trạng thái tính năng đánh giá trải nghiệm.',
      });
    }
  });

  app.post('/api/admin/models/override', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const { taskType, modelId } = (req.body || {}) as { taskType: AiTaskType; modelId: string | null };
      if (!taskType) {
        res.status(400).json({ error: 'Thiếu taskType.' });
        return;
      }
      const updated = await setOneTimeTaskOverride({
        taskType,
        modelId: modelId || null,
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      res.json({ config: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Không thể đặt model override.' });
    }
  });

  app.post('/api/admin/models/test', requireSuperAdmin, async (req, res) => {
    try {
      const { modelId } = (req.body || {}) as { modelId?: string };
      const targetModel = (modelId || MISTRAL_PRIMARY_MODEL).trim();
      const result = await testModelConnectivity(targetModel);
      res.json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        modelId: String(req.body?.modelId || MISTRAL_PRIMARY_MODEL),
        latencyMs: 0,
        message: err instanceof Error ? err.message : 'Không thể kiểm tra kết nối model.',
      });
    }
  });

  app.get('/api/admin/debug/snapshot', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const [config, mistralStatus, providerKeys] = await Promise.all([
        loadAuthoritativeAiConfig(user.idToken),
        getMistralKeyStatus(user.idToken),
        getProviderKeysStatus(user.idToken),
      ]);
      const taskTypes: AiTaskType[] = [
        'subject_classification',
        'curriculum_extraction',
        'claim_validation',
        'knowledge_analysis',
        'completeness_analysis',
        'quiz_blueprint',
        'quiz_generation',
        'feedback_analysis',
      ];
      const taskRouting = taskTypes.map((t) => resolveModelForTask(t, config));
      res.json({
        timestamp: new Date().toISOString(),
        adminEmail: user.email,
        activeModel: config.activeModel,
        adaptiveLongTextThresholdChars: config.adaptiveLongTextThresholdChars,
        enabled: config.enabled,
        configuredProviders: {
          mistral: isMistralConfigured(),
          groq: isGroqConfigured(),
          cloudflare: isCloudflareConfigured(),
          iteracompute: isIteracomputeConfigured(),
        },
        singleKeyStatus: mistralStatus,
        providerKeys,
        taskRouting,
        executionLogs: getRecentExecutionLogs().slice(0, 40),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Không thể tải snapshot debug hệ thống.',
      });
    }
  });

  app.post('/api/admin/debug/diagnostics', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const config = await loadAuthoritativeAiConfig(user.idToken);
      const checks: Array<{
        provider: 'mistral' | 'groq' | 'cloudflare' | 'iteracompute';
        mode: 'text' | 'json_schema';
        configured: boolean;
        ok: boolean;
        requestedModel: string;
        resolvedModel: string;
        latencyMs: number;
        detail: string;
        availableModels?: string[];
      }> = [];

      // 1. Probe Mistral AI (JSON mode)
      if (isMistralConfigured()) {
        const targetMistral = config.activeModel.startsWith('mistral:')
          ? config.activeModel
          : MISTRAL_PRIMARY_MODEL;
        const mStart = Date.now();
        try {
          const mistralResp = await callWithTimeout(
            (signal) =>
              callMistralChatCompletion({
                modelId: targetMistral,
                prompt: 'Trả về JSON đúng chuẩn: {"status":"OK","provider":"mistral"}',
                jsonMode: true,
                jsonSchemaHint: '{"status":"OK","provider":"mistral"}',
                maxOutputTokens: 256,
                signal,
              }),
            15_000
          );
          const parsed = JSON.parse(mistralResp.text || '{}') as { status?: string };
          checks.push({
            provider: 'mistral',
            mode: 'json_schema',
            configured: true,
            ok: Boolean(parsed && typeof parsed === 'object'),
            requestedModel: targetMistral,
            resolvedModel: mistralResp.resolvedModel || targetMistral,
            latencyMs: Date.now() - mStart,
            detail: `JSON Mode thành công trên ${mistralResp.resolvedModel} (${mistralResp.text.slice(0, 90)})`,
          });
        } catch (err) {
          checks.push({
            provider: 'mistral',
            mode: 'json_schema',
            configured: true,
            ok: false,
            requestedModel: targetMistral,
            resolvedModel: targetMistral,
            latencyMs: Date.now() - mStart,
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      } else {
        checks.push({
          provider: 'mistral',
          mode: 'json_schema',
          configured: false,
          ok: false,
          requestedModel: MISTRAL_PRIMARY_MODEL,
          resolvedModel: '-',
          latencyMs: 0,
          detail: 'Chưa cấu hình Mistral AI API Key.',
        });
      }

      // 2. Probe Groq (JSON mode)
      if (isGroqConfigured()) {
        const groqKey = getGroqApiKey();
        const availableGroq = await fetchAvailableGroqChatModels(groqKey, undefined, true);
        const targetGroq = config.activeModel.startsWith('groq:')
          ? config.activeModel
          : 'groq:openai/gpt-oss-120b';
        const tStart = Date.now();
        try {
          const jsonResp = await callWithTimeout(
            (signal) =>
              callGroqChatCompletion({
                modelId: targetGroq,
                prompt: 'Kiểm tra JSON mode cho hệ thống Kiểm định: trả về {"status":"OK","subject":"vat_ly"}',
                jsonMode: true,
                jsonSchemaHint: '{"status":"OK","subject":"vat_ly"}',
                maxOutputTokens: 256,
                signal,
              }),
            15_000
          );
          const parsed = JSON.parse(jsonResp.text || '{}') as { status?: string };
          checks.push({
            provider: 'groq',
            mode: 'json_schema',
            configured: true,
            ok: Boolean(parsed && typeof parsed === 'object'),
            requestedModel: targetGroq,
            resolvedModel: jsonResp.resolvedModel || targetGroq,
            latencyMs: Date.now() - tStart,
            detail: `JSON Mode thành công (${jsonResp.text.slice(0, 90)})`,
            availableModels: availableGroq.slice(0, 12),
          });
        } catch (err) {
          checks.push({
            provider: 'groq',
            mode: 'json_schema',
            configured: true,
            ok: false,
            requestedModel: targetGroq,
            resolvedModel: targetGroq,
            latencyMs: Date.now() - tStart,
            detail: err instanceof Error ? err.message : String(err),
            availableModels: availableGroq.slice(0, 12),
          });
        }
      } else {
        checks.push({
          provider: 'groq',
          mode: 'json_schema',
          configured: false,
          ok: false,
          requestedModel: 'groq:openai/gpt-oss-120b',
          resolvedModel: '-',
          latencyMs: 0,
          detail: 'Chưa cấu hình Groq API Key.',
        });
      }

      // 3. Probe Cloudflare (JSON mode)
      if (isCloudflareConfigured()) {
        const targetCf = config.activeModel.startsWith('cf:')
          ? config.activeModel
          : 'cf:@cf/meta/llama-3.3-70b-instruct-fp8-fast';
        const cStart = Date.now();
        try {
          const cfResp = await callWithTimeout(
            (signal) =>
              callCloudflareChatCompletion({
                modelId: targetCf,
                prompt: 'Trả về JSON hợp lệ: {"status":"OK","provider":"cloudflare"}',
                jsonMode: true,
                jsonSchemaHint: '{"status":"OK","provider":"cloudflare"}',
                maxOutputTokens: 256,
                signal,
              }),
            15_000
          );
          const parsed = JSON.parse(cfResp.text || '{}') as { status?: string };
          checks.push({
            provider: 'cloudflare',
            mode: 'json_schema',
            configured: true,
            ok: Boolean(parsed && typeof parsed === 'object'),
            requestedModel: targetCf,
            resolvedModel: cfResp.resolvedModel || targetCf,
            latencyMs: Date.now() - cStart,
            detail: `JSON Mode thành công (${cfResp.text.slice(0, 90)})`,
          });
        } catch (err) {
          checks.push({
            provider: 'cloudflare',
            mode: 'json_schema',
            configured: true,
            ok: false,
            requestedModel: targetCf,
            resolvedModel: targetCf,
            latencyMs: Date.now() - cStart,
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      } else {
        checks.push({
          provider: 'cloudflare',
          mode: 'json_schema',
          configured: false,
          ok: false,
          requestedModel: 'cf:@cf/meta/llama-3.3-70b-instruct-fp8-fast',
          resolvedModel: '-',
          latencyMs: 0,
          detail: 'Chưa cấu hình Cloudflare Workers AI.',
        });
      }

      // 4. Probe IteraCompute (JSON mode)
      if (isIteracomputeConfigured()) {
        const targetIc = config.activeModel.startsWith('iteracompute:')
          ? config.activeModel
          : ITERACOMPUTE_PRIMARY_MODEL;
        const icStart = Date.now();
        try {
          const icResp = await callWithTimeout(
            (signal) =>
              callIteracomputeChatCompletion({
                modelId: targetIc,
                prompt: 'Trả về JSON hợp lệ: {"status":"OK","provider":"iteracompute"}',
                jsonMode: true,
                jsonSchemaHint: '{"status":"OK","provider":"iteracompute"}',
                maxOutputTokens: 256,
                signal,
              }),
            15_000
          );
          const parsed = JSON.parse(icResp.text || '{}') as { status?: string };
          checks.push({
            provider: 'iteracompute',
            mode: 'json_schema',
            configured: true,
            ok: Boolean(parsed && typeof parsed === 'object'),
            requestedModel: targetIc,
            resolvedModel: icResp.resolvedModel || targetIc,
            latencyMs: Date.now() - icStart,
            detail: `JSON Mode thành công (${icResp.text.slice(0, 90)})`,
          });
        } catch (err) {
          checks.push({
            provider: 'iteracompute',
            mode: 'json_schema',
            configured: true,
            ok: false,
            requestedModel: targetIc,
            resolvedModel: targetIc,
            latencyMs: Date.now() - icStart,
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      } else {
        checks.push({
          provider: 'iteracompute',
          mode: 'json_schema',
          configured: false,
          ok: false,
          requestedModel: ITERACOMPUTE_PRIMARY_MODEL,
          resolvedModel: '-',
          latencyMs: 0,
          detail: 'Chưa cấu hình IteraCompute API Key.',
        });
      }

      res.json({
        ranAt: new Date().toISOString(),
        activeModel: config.activeModel,
        checks,
        executionLogs: getRecentExecutionLogs().slice(0, 20),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Lỗi khi chạy chẩn đoán AI.',
      });
    }
  });

  app.get('/api/admin/roles', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const admins = await firestoreRestList<{ uid: string; role: string; grantedAt: string; email?: string }>(
        'admins',
        user.idToken,
        100
      );
      res.json({
        admins,
        protectedEmails: Array.from(PROTECTED_SUPER_ADMIN_EMAILS),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Không tải được danh sách Admin.' });
    }
  });

  app.post('/api/admin/roles', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    const { identifier } = req.body as { identifier?: string };
    const clean = (identifier || '').trim();
    if (!clean) {
      res.status(400).json({ error: 'Vui lòng nhập UID hoặc Email tài khoản cần cấp quyền Super Admin.' });
      return;
    }

    try {
      let targetUid = clean;
      if (clean.includes('@')) {
        let resolvedFromAdmin = '';
        const adminAuth = await getAdminAuth();
        if (adminAuth) {
          try {
            const fbUser = await adminAuth.getUserByEmail(clean);
            resolvedFromAdmin = fbUser.uid;
          } catch {
            // Ignore ADC errors on serverless environments without service account
          }
        }
        if (resolvedFromAdmin) {
          targetUid = resolvedFromAdmin;
        } else {
          const usersList = await firestoreRestList<{ uid?: string; email?: string }>('users', user.idToken, 200);
          const matchedUser = usersList.find((u) => (u.email || '').trim().toLowerCase() === clean.toLowerCase());
          if (!matchedUser?.uid) {
            throw new Error(
              `Không tìm thấy tài khoản có email "${clean}". Người dùng cần đăng nhập ít nhất 1 lần trước khi cấp quyền theo Email, hoặc hãy nhập trực tiếp UID.`
            );
          }
          targetUid = matchedUser.uid;
        }
      }

      if (!isValidFirestoreDocId(targetUid)) {
        res.status(400).json({ error: 'UID tài khoản không hợp lệ.' });
        return;
      }

      const now = new Date().toISOString();
      const record = {
        uid: targetUid,
        role: 'super_admin',
        grantedAt: now,
      };
      await firestoreRestSet(`admins/${targetUid}`, record, user.idToken);
      invalidateVerifiedTokenCacheForUid(targetUid);
      await recordAuditLog(
        {
          actorUid: user.uid,
          actorEmail: user.email,
          action: 'SUPER_ADMIN_GRANTED',
          resourceType: 'admins',
          resourceId: targetUid,
          status: 'success',
          metadata: { identifier: clean },
        },
        user.idToken
      );
      res.json({ ok: true, admin: record });
    } catch (err) {
      res.status(400).json({
        error: `Không tìm thấy hoặc không cấp được quyền: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });

  app.delete('/api/admin/roles/:uid', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    const targetUid = req.params.uid;
    if (!targetUid || !isValidFirestoreDocId(targetUid)) {
      res.status(400).json({ error: 'UID cần thu hồi không hợp lệ.' });
      return;
    }
    if (targetUid === user.uid) {
      res.status(400).json({ error: 'Không thể tự thu hồi quyền Super Admin của chính mình.' });
      return;
    }

    try {
      const existingAdmins = await firestoreRestList<{ uid: string }>('admins', user.idToken, 50);
      if (existingAdmins.length <= 1 && PROTECTED_SUPER_ADMIN_EMAILS.size === 0) {
        res.status(400).json({ error: 'Phải giữ lại ít nhất 1 tài khoản Super Admin trong hệ thống.' });
        return;
      }

      // Check if user doc belongs to protected owner email
      const userDoc = await firestoreRestGet<{ email?: string }>(`users/${targetUid}`, user.idToken);
      if (userDoc?.email && PROTECTED_SUPER_ADMIN_EMAILS.has(userDoc.email.toLowerCase())) {
        res.status(400).json({ error: 'Không thể thu hồi quyền của tài khoản chủ sở hữu mặc định.' });
        return;
      }

      await firestoreRestDelete(`admins/${targetUid}`, user.idToken);
      invalidateVerifiedTokenCacheForUid(targetUid);
      await recordAuditLog(
        {
          actorUid: user.uid,
          actorEmail: user.email,
          action: 'SUPER_ADMIN_REVOKED',
          resourceType: 'admins',
          resourceId: targetUid,
          status: 'success',
          metadata: {},
        },
        user.idToken
      );
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Không thể thu hồi quyền Admin.',
      });
    }
  });

  // --- Super Admin Primary Provider Key Alias (/api/admin/key -> Mistral AI) ---
  app.get('/api/admin/key', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const singleKeyStatus = await getMistralKeyStatus(user.idToken);
      const cfg = getAuthoritativeAiConfigSnapshot();
      res.json({
        singleKeyStatus,
        coldStartReadiness: evaluateColdStartReadiness(cfg.activeModel),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Không kiểm tra được trạng thái API key.' });
    }
  });

  app.post('/api/admin/key', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const { apiKey, label } = (req.body || {}) as { apiKey?: string; label?: string };
      if (!apiKey || typeof apiKey !== 'string') {
        res.status(400).json({ error: 'Vui lòng nhập Mistral AI API key.' });
        return;
      }
      const result = await setMistralApiKey({
        rawKey: apiKey,
        label,
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      clearProviderCooldown('mistral');
      const cfg = getAuthoritativeAiConfigSnapshot();
      res.json({
        singleKeyStatus: result.status,
        providerKeys: await getProviderKeysStatus(user.idToken),
        mistralConfigured: isMistralConfigured(),
        coldStartReadiness: evaluateColdStartReadiness(cfg.activeModel),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Không thể lưu Mistral AI API key.' });
    }
  });

  app.post('/api/admin/key/test', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const { apiKey } = (req.body || {}) as { apiKey?: string };
      const result = await testMistralApiKey({
        rawKeyOverride: typeof apiKey === 'string' ? apiKey : undefined,
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        status: 'Temporary provider error',
        message: err instanceof Error ? err.message : 'Không thể kiểm tra Mistral AI API key.',
        testedSource: 'none',
        testedAt: new Date().toISOString(),
      });
    }
  });

  app.delete('/api/admin/key', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const result = await clearMistralApiKey({
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      const cfg = getAuthoritativeAiConfigSnapshot();
      res.json({
        singleKeyStatus: result.status,
        providerKeys: await getProviderKeysStatus(user.idToken),
        mistralConfigured: isMistralConfigured(),
        coldStartReadiness: evaluateColdStartReadiness(cfg.activeModel),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Không thể xóa Mistral AI API key.' });
    }
  });

  // --- Super Admin 4-Provider Keys (Mistral AI, Groq Cloud, Cloudflare Workers AI & IteraCompute) ---
  app.get('/api/admin/provider-keys', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const providerKeys = await getProviderKeysStatus(user.idToken);
      const cfg = getAuthoritativeAiConfigSnapshot();
      res.json({
        providerKeys,
        coldStartReadiness: evaluateColdStartReadiness(cfg.activeModel),
        mistralConfigured: isMistralConfigured(),
        groqConfigured: isGroqConfigured(),
        cloudflareConfigured: isCloudflareConfigured(),
        iteracomputeConfigured: isIteracomputeConfigured(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Không tải được trạng thái API key.',
      });
    }
  });

  app.post('/api/admin/provider-keys/mistral', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const { apiKey, label } = (req.body || {}) as { apiKey?: string; label?: string };
      if (!apiKey || typeof apiKey !== 'string') {
        res.status(400).json({ error: 'Vui lòng nhập Mistral AI API Key.' });
        return;
      }
      const result = await setMistralApiKey({
        rawKey: apiKey,
        label,
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      clearProviderCooldown('mistral');
      const cfg = getAuthoritativeAiConfigSnapshot();
      res.json({
        mistralStatus: result.status,
        providerKeys: await getProviderKeysStatus(user.idToken),
        mistralConfigured: isMistralConfigured(),
        coldStartReadiness: evaluateColdStartReadiness(cfg.activeModel),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Không thể lưu Mistral AI API Key.',
      });
    }
  });

  app.post('/api/admin/provider-keys/mistral/test', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const { apiKey } = (req.body || {}) as { apiKey?: string };
      const result = await testMistralApiKey({
        rawKeyOverride: typeof apiKey === 'string' ? apiKey : undefined,
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      if (result.status === 'Connected') {
        clearProviderCooldown('mistral');
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({
        status: 'Temporary provider error',
        message: err instanceof Error ? err.message : 'Không thể kiểm tra Mistral AI API Key.',
        testedSource: 'none',
        testedAt: new Date().toISOString(),
      });
    }
  });

  app.delete('/api/admin/provider-keys/mistral', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const result = await clearMistralApiKey({
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      const cfg = getAuthoritativeAiConfigSnapshot();
      res.json({
        mistralStatus: result.status,
        providerKeys: await getProviderKeysStatus(user.idToken),
        mistralConfigured: isMistralConfigured(),
        coldStartReadiness: evaluateColdStartReadiness(cfg.activeModel),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Không thể gỡ Mistral AI API Key.',
      });
    }
  });

  app.post('/api/admin/provider-keys/groq', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const { apiKey, label } = (req.body || {}) as { apiKey?: string; label?: string };
      if (!apiKey || typeof apiKey !== 'string') {
        res.status(400).json({ error: 'Vui lòng nhập Groq API Key (bắt đầu bằng gsk_...).' });
        return;
      }
      const result = await setGroqApiKey({
        rawKey: apiKey,
        label,
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      clearProviderCooldown('groq');
      res.json({
        groqStatus: result.status,
        providerKeys: await getProviderKeysStatus(user.idToken),
        groqConfigured: isGroqConfigured(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Không thể lưu Groq API Key.',
      });
    }
  });

  app.post('/api/admin/provider-keys/groq/test', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const { apiKey } = (req.body || {}) as { apiKey?: string };
      const result = await testGroqApiKey({
        rawKeyOverride: typeof apiKey === 'string' ? apiKey : undefined,
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      if (result.status === 'Connected') {
        clearProviderCooldown('groq');
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({
        status: 'Temporary provider error',
        message: err instanceof Error ? err.message : 'Không thể kiểm tra Groq API Key.',
        testedSource: 'none',
        testedAt: new Date().toISOString(),
      });
    }
  });

  app.delete('/api/admin/provider-keys/groq', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const result = await clearGroqApiKey({
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      clearProviderCooldown('groq');
      res.json({
        groqStatus: result.status,
        providerKeys: await getProviderKeysStatus(user.idToken),
        groqConfigured: isGroqConfigured(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Không thể gỡ Groq API Key.',
      });
    }
  });

  app.post('/api/admin/provider-keys/cloudflare', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const { accountId, apiToken, label } = (req.body || {}) as {
        accountId?: string;
        apiToken?: string;
        label?: string;
      };
      if (!accountId || typeof accountId !== 'string' || !apiToken || typeof apiToken !== 'string') {
        res.status(400).json({ error: 'Vui lòng nhập đầy đủ Cloudflare Account ID và API Token.' });
        return;
      }
      const result = await setCloudflareCredentials({
        accountId,
        apiToken,
        label,
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      clearProviderCooldown('cloudflare');
      res.json({
        cloudflareStatus: result.status,
        providerKeys: await getProviderKeysStatus(user.idToken),
        cloudflareConfigured: isCloudflareConfigured(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Không thể lưu thông tin Cloudflare Workers AI.',
      });
    }
  });

  app.post('/api/admin/provider-keys/cloudflare/test', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const { accountId, apiToken } = (req.body || {}) as {
        accountId?: string;
        apiToken?: string;
      };
      const result = await testCloudflareCredentials({
        accountIdOverride: typeof accountId === 'string' ? accountId : undefined,
        apiTokenOverride: typeof apiToken === 'string' ? apiToken : undefined,
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      if (result.status === 'Connected') {
        clearProviderCooldown('cloudflare');
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({
        status: 'Temporary provider error',
        message: err instanceof Error ? err.message : 'Không thể kiểm tra Cloudflare Workers AI.',
        testedSource: 'none',
        testedAt: new Date().toISOString(),
      });
    }
  });

  app.delete('/api/admin/provider-keys/cloudflare', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const result = await clearCloudflareCredentials({
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      clearProviderCooldown('cloudflare');
      res.json({
        cloudflareStatus: result.status,
        providerKeys: await getProviderKeysStatus(user.idToken),
        cloudflareConfigured: isCloudflareConfigured(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Không thể gỡ thông tin Cloudflare Workers AI.',
      });
    }
  });

  app.post('/api/admin/provider-keys/iteracompute', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const { apiKey, label } = (req.body || {}) as { apiKey?: string; label?: string };
      if (!apiKey || typeof apiKey !== 'string') {
        res.status(400).json({ error: 'Vui lòng nhập IteraCompute API Key (bắt đầu bằng ick_live_...).' });
        return;
      }
      const result = await setIteracomputeApiKey({
        rawKey: apiKey,
        label,
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      clearProviderCooldown('iteracompute');
      const cfg = getAuthoritativeAiConfigSnapshot();
      res.json({
        iteracomputeStatus: result.status,
        providerKeys: await getProviderKeysStatus(user.idToken),
        iteracomputeConfigured: isIteracomputeConfigured(),
        coldStartReadiness: evaluateColdStartReadiness(cfg.activeModel),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Không thể lưu IteraCompute API Key.',
      });
    }
  });

  app.post('/api/admin/provider-keys/iteracompute/test', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const { apiKey } = (req.body || {}) as { apiKey?: string };
      const result = await testIteracomputeApiKey({
        rawKeyOverride: typeof apiKey === 'string' ? apiKey : undefined,
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      if (result.status === 'Connected') {
        clearProviderCooldown('iteracompute');
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({
        status: 'Temporary provider error',
        message: err instanceof Error ? err.message : 'Không thể kiểm tra IteraCompute API Key.',
        testedSource: 'none',
        testedAt: new Date().toISOString(),
      });
    }
  });

  app.delete('/api/admin/provider-keys/iteracompute', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    try {
      const result = await clearIteracomputeApiKey({
        actorUid: user.uid,
        actorEmail: user.email,
        idToken: user.idToken,
      });
      clearProviderCooldown('iteracompute');
      const cfg = getAuthoritativeAiConfigSnapshot();
      res.json({
        iteracomputeStatus: result.status,
        providerKeys: await getProviderKeysStatus(user.idToken),
        iteracomputeConfigured: isIteracomputeConfigured(),
        coldStartReadiness: evaluateColdStartReadiness(cfg.activeModel),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Không thể gỡ IteraCompute API Key.',
      });
    }
  });

  app.post('/api/admin/references/ingest-url', requireSuperAdmin, async (req, res) => {
    const { url, referenceId, grade, subject, textbookSeries } = req.body as {
      url: string;
      referenceId: string;
      grade: GradeLevel;
      subject: SubjectId;
      textbookSeries: string;
    };
    try {
      const result = await ingestReferenceFromUrl({
        url,
        referenceId,
        grade,
        subject,
        textbookSeries,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/admin/references/ingest-pdf', requireSuperAdmin, upload.single('file'), async (req, res) => {
    const file = req.file;
    const { referenceId, grade, subject, textbookSeries } = req.body as {
      referenceId: string;
      grade: GradeLevel;
      subject: SubjectId;
      textbookSeries: string;
    };
    if (!file || file.mimetype !== 'application/pdf' || !hasValidMagicSignature(file.buffer, 'application/pdf')) {
      res.status(400).json({ error: 'Vui lòng tải lên tệp PDF hợp lệ.' });
      return;
    }
    try {
      const result = await ingestReferenceFromPdfBuffer({
        buffer: file.buffer,
        referenceId,
        grade: grade || '10',
        subject: subject || 'khac',
        textbookSeries: textbookSeries || 'Sách giáo khoa',
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/admin/references/ingest-docx', requireSuperAdmin, upload.single('file'), async (req, res) => {
    const file = req.file;
    const { referenceId, grade, subject, textbookSeries } = req.body as {
      referenceId: string;
      grade: GradeLevel;
      subject: SubjectId;
      textbookSeries: string;
    };
    const docxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (!file || file.mimetype !== docxMime || !hasValidMagicSignature(file.buffer, docxMime)) {
      res.status(400).json({ error: 'Vui lòng tải lên tệp DOCX hợp lệ.' });
      return;
    }
    try {
      const result = await ingestReferenceFromDocxBuffer({
        buffer: file.buffer,
        referenceId,
        grade: grade || '10',
        subject: subject || 'khac',
        textbookSeries: textbookSeries || 'Tài liệu giáo viên',
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/admin/references/ingest-text', requireSuperAdmin, async (req, res) => {
    const { mode, content, referenceId, grade, subject, textbookSeries } = req.body as {
      mode: 'text' | 'json';
      content: string;
      referenceId: string;
      grade: GradeLevel;
      subject: SubjectId;
      textbookSeries: string;
    };
    try {
      const result = ingestReferenceFromTextOrJson({
        mode: mode === 'json' ? 'json' : 'text',
        content,
        referenceId,
        grade: grade || '10',
        subject: subject || 'khac',
        textbookSeries: textbookSeries || 'Tài liệu tham chiếu',
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/admin/references/synthesize-outline', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    const { grade, subject, textbookSeries, title, customTocHint } = req.body as {
      grade?: GradeLevel;
      subject?: SubjectId;
      textbookSeries?: string;
      title?: string;
      customTocHint?: string;
    };
    const tokensOut: TokenTelemetry = { promptTokens: 0, candidateTokens: 0, totalTokens: 0 };
    try {
      const cfg = await loadAuthoritativeAiConfig(user.idToken);
      const result = await TextbookSynthesisService.synthesizeOutline({
        grade: grade || '10',
        subject: subject || 'hoa_hoc',
        textbookSeries: textbookSeries || 'Kết nối tri thức với cuộc sống',
        title,
        customTocHint,
        tokensOut,
        config: cfg,
        idToken: user.idToken,
      });
      recordUsageEvent({
        uid: user.uid,
        email: user.email,
        requestType: 'analysis',
        outcome: 'success',
        promptTokens: tokensOut.promptTokens,
        candidateTokens: tokensOut.candidateTokens,
        totalTokens: tokensOut.totalTokens,
      });
      void persistUsageSnapshot(user.idToken, user.isSuperAdmin, user.uid);
      res.json(result);
    } catch (err) {
      const mapped = mapGeminiErrorResponse(err, true);
      res.status(mapped.status).json({ code: mapped.code, error: mapped.error });
    }
  });

  app.post('/api/admin/references/synthesize-chapter', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    const {
      referenceId,
      grade,
      subject,
      textbookSeries,
      chapterIndex,
      chapterTitle,
      lessons,
      estimatedPageStart,
    } = req.body as {
      referenceId: string;
      grade?: GradeLevel;
      subject?: SubjectId;
      textbookSeries?: string;
      chapterIndex?: number;
      chapterTitle: string;
      lessons?: string[];
      estimatedPageStart?: number;
    };

    if (!referenceId || !chapterTitle) {
      res.status(400).json({ error: 'Thiếu mã sách tham chiếu (referenceId) hoặc tên chương (chapterTitle).' });
      return;
    }

    const tokensOut: TokenTelemetry = { promptTokens: 0, candidateTokens: 0, totalTokens: 0 };
    try {
      const cfg = await loadAuthoritativeAiConfig(user.idToken);
      const chunks = await TextbookSynthesisService.synthesizeChapterChunks({
        referenceId,
        grade: grade || '10',
        subject: subject || 'hoa_hoc',
        textbookSeries: textbookSeries || 'Kết nối tri thức với cuộc sống',
        chapterIndex: Math.max(1, Number(chapterIndex) || 1),
        chapterTitle,
        lessons: Array.isArray(lessons) ? lessons : [],
        estimatedPageStart: Math.max(1, Number(estimatedPageStart) || 1),
        tokensOut,
        config: cfg,
        idToken: user.idToken,
      });
      recordUsageEvent({
        uid: user.uid,
        email: user.email,
        requestType: 'analysis',
        outcome: 'success',
        promptTokens: tokensOut.promptTokens,
        candidateTokens: tokensOut.candidateTokens,
        totalTokens: tokensOut.totalTokens,
      });
      void persistUsageSnapshot(user.idToken, user.isSuperAdmin, user.uid);
      res.json({ chunks });
    } catch (err) {
      const mapped = mapGeminiErrorResponse(err, true);
      res.status(mapped.status).json({ code: mapped.code, error: mapped.error });
    }
  });

  app.post(
    '/api/admin/references/ocr-pages',
    requireSuperAdmin,
    upload.array('files', 4),
    async (req, res) => {
      const user = req.authUser!;
      const rawFiles = (req.files as Express.Multer.File[]) || [];
      if (rawFiles.length === 0) {
        res.status(400).json({ error: 'Không có trang ảnh nào được gửi lên để đọc OCR.' });
        return;
      }
      const allowedImageMimes = new Set(['image/jpeg', 'image/png', 'image/webp']);
      for (const f of rawFiles) {
        if (!allowedImageMimes.has(f.mimetype) || !hasValidMagicSignature(f.buffer, f.mimetype)) {
          res.status(400).json({
            error: 'Chỉ chấp nhận tệp ảnh JPG, PNG hoặc WEBP hợp lệ khi đọc OCR sách tham chiếu.',
          });
          return;
        }
      }

      const { pageNumbers: rawPageNumbers, grade, subject, textbookSeries } = req.body as {
        pageNumbers?: string;
        grade?: GradeLevel;
        subject?: SubjectId;
        textbookSeries?: string;
      };

      let parsedPageNums: number[] = [];
      try {
        if (rawPageNumbers) {
          const arr = JSON.parse(rawPageNumbers);
          if (Array.isArray(arr)) parsedPageNums = arr.map((n) => Number(n) || 1);
        }
      } catch {
        parsedPageNums = [];
      }

      const tokensOut: TokenTelemetry = { promptTokens: 0, candidateTokens: 0, totalTokens: 0 };
      try {
        const cfg = await loadAuthoritativeAiConfig(user.idToken);
        const pages = await TextbookSynthesisService.ocrScannedTextbookPages({
          files: rawFiles.map((f, idx) => ({
            buffer: f.buffer,
            mimeType: f.mimetype || 'image/jpeg',
            pageNumber: parsedPageNums[idx] || idx + 1,
          })),
          grade: grade || '10',
          subject: subject || 'hoa_hoc',
          textbookSeries: textbookSeries || 'Sách giáo khoa',
          tokensOut,
          config: cfg,
          idToken: user.idToken,
        });
        recordUsageEvent({
          uid: user.uid,
          email: user.email,
          requestType: 'ocr',
          outcome: 'success',
          promptTokens: tokensOut.promptTokens,
          candidateTokens: tokensOut.candidateTokens,
          totalTokens: tokensOut.totalTokens,
        });
        void persistUsageSnapshot(user.idToken, user.isSuperAdmin, user.uid);
        res.json({ pages });
      } catch (err) {
        const mapped = mapGeminiErrorResponse(err, true);
        res.status(mapped.status).json({ code: mapped.code, error: mapped.error });
      }
    }
  );

  // --- Admin Exam Blueprint & Exam Generator Endpoints ---
  app.post('/api/admin/exams/blueprint', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    const {
      title,
      grade,
      subject,
      textbookSeries,
      examType,
      academicYear,
      semester,
      chapters,
      durationMinutes,
      totalScore,
      referenceChunks,
    } = req.body as {
      title?: string;
      grade: GradeLevel;
      subject: SubjectId;
      textbookSeries: string;
      examType: ExamType;
      academicYear?: string;
      semester?: '1' | '2';
      chapters?: string[];
      durationMinutes?: number;
      totalScore?: number;
      referenceChunks?: ReferenceChunk[];
    };

    const tokens: TokenTelemetry = { promptTokens: 0, candidateTokens: 0, totalTokens: 0 };
    try {
      const cfg = await loadAuthoritativeAiConfig(user.idToken);
      const blueprint = await ExamPipelineService.generateBlueprint({
        title,
        grade: grade || '10',
        subject: subject || 'toan',
        textbookSeries: textbookSeries || 'Kết nối tri thức với cuộc sống',
        examType: examType || 'giua_ky_1',
        academicYear: academicYear || '2026-2027',
        semester: semester === '2' ? '2' : '1',
        chapters: Array.isArray(chapters) ? chapters : [],
        durationMinutes: Math.max(15, Math.min(180, Number(durationMinutes) || 45)),
        totalScore: Math.max(1, Math.min(100, Number(totalScore) || 10)),
        referenceChunks: referenceChunks || [],
        actorUid: user.uid,
        tokensOut: tokens,
        config: cfg,
        idToken: user.idToken,
      });
      res.json({ blueprint, tokenUsage: tokens });
    } catch (err) {
      const mapped = mapGeminiErrorResponse(err, true);
      res.status(mapped.status).json(mapped);
    }
  });

  app.post('/api/admin/exams/generate', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    const { blueprint, referenceChunks } = req.body as {
      blueprint: ExamBlueprint;
      referenceChunks?: ReferenceChunk[];
    };
    if (!blueprint || !Array.isArray(blueprint.rows) || blueprint.rows.length === 0) {
      res.status(400).json({ error: 'Cần có ma trận đề hợp lệ trước khi sinh đề thi.' });
      return;
    }

    const tokens: TokenTelemetry = { promptTokens: 0, candidateTokens: 0, totalTokens: 0 };
    try {
      const cfg = await loadAuthoritativeAiConfig(user.idToken);
      const generated = await ExamPipelineService.generateExamFromBlueprint({
        blueprint,
        referenceChunks: referenceChunks || [],
        tokensOut: tokens,
        config: cfg,
        idToken: user.idToken,
      });
      const now = new Date().toISOString();
      const exam: ExamDocument = {
        examId: `exam_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        blueprintId: blueprint.blueprintId,
        title: blueprint.title,
        description: `Đề kiểm tra được sinh từ ma trận "${blueprint.title}".`,
        grade: blueprint.grade,
        subject: blueprint.subject,
        textbookSeries: blueprint.textbookSeries,
        examType: blueprint.examType,
        academicYear: blueprint.academicYear,
        semester: blueprint.semester,
        chapters: blueprint.chapters || [],
        durationMinutes: blueprint.durationMinutes,
        totalScore: blueprint.totalScore,
        allowRetake: true,
        published: false,
        validationStatus: generated.validationStatus,
        questions: generated.questions.slice(0, 60),
        createdBy: user.uid,
        createdAt: now,
        updatedAt: now,
      };
      res.json({ exam, ...generated, tokenUsage: tokens });
    } catch (err) {
      const mapped = mapGeminiErrorResponse(err, true);
      res.status(mapped.status).json(mapped);
    }
  });

  app.post('/api/admin/exams/import-sample', requireSuperAdmin, upload.array('files', 25), async (req, res) => {
    const user = req.authUser!;
    const uploadedFiles = ((req.files as Express.Multer.File[]) || []).map((f) => ({
      ...f,
      originalname: repairUtf8Mojibake(f.originalname),
    }));
    if (uploadedFiles.length === 0) {
      res.status(400).json({ error: 'Vui lòng chọn file đề mẫu (PDF, DOCX hoặc ảnh).' });
      return;
    }

    const body = (req.body || {}) as Record<string, string | undefined>;
    const tokens: TokenTelemetry = { promptTokens: 0, candidateTokens: 0, totalTokens: 0 };
    try {
      const cfg = await loadAuthoritativeAiConfig(user.idToken);
      const maxBytes = (cfg.rateLimitConfig?.maximumFileSizeMb || 20) * 1024 * 1024;
      for (const f of uploadedFiles) {
        if (!ALLOWED_UPLOAD_MIMES.has(f.mimetype)) {
          res.status(400).json({
            error: `Định dạng file "${f.originalname}" không được hỗ trợ. Chỉ chấp nhận PDF, DOCX, JPG, PNG, WEBP.`,
          });
          return;
        }
        if (f.size > maxBytes) {
          res.status(400).json({
            error: `File "${f.originalname}" vượt quá giới hạn ${cfg.rateLimitConfig?.maximumFileSizeMb || 20}MB.`,
          });
          return;
        }
        if (!hasValidMagicSignature(f.buffer, f.mimetype)) {
          res.status(400).json({
            error: `File "${f.originalname}" có chữ ký nhị phân không khớp định dạng hoặc bị hỏng.`,
          });
          return;
        }
      }

      const result = await ExamPipelineService.extractQuestionsFromSampleExam({
        files: uploadedFiles.map((f) => ({
          buffer: f.buffer,
          mimeType: f.mimetype,
          originalName: f.originalname,
        })),
        title: body.title,
        grade: body.grade === '11' || body.grade === '12' ? body.grade : '10',
        subject: (body.subject as SubjectId) || 'toan',
        textbookSeries: body.textbookSeries || 'Kết nối tri thức với cuộc sống',
        examType: (body.examType as ExamType) || 'giua_ky_1',
        academicYear: body.academicYear || '2026-2027',
        semester: body.semester === '2' ? '2' : '1',
        durationMinutes: Math.max(15, Math.min(180, Number(body.durationMinutes) || 45)),
        totalScore: Math.max(1, Math.min(100, Number(body.totalScore) || 10)),
        includeTrueFalse: body.includeTrueFalse === 'true',
        actorUid: user.uid,
        tokensOut: tokens,
        config: cfg,
        idToken: user.idToken,
      });
      res.json({ ...result, tokenUsage: tokens });
    } catch (err) {
      const mapped = mapGeminiErrorResponse(err, true);
      res.status(mapped.status).json(mapped);
    }
  });

  app.post('/api/admin/exams/rewrite-question', requireSuperAdmin, async (req, res) => {
    const user = req.authUser!;
    const { question, instruction, grade, subject, textbookSeries } = req.body as {
      question: ExamQuestion;
      instruction: string;
      grade: GradeLevel;
      subject: SubjectId;
      textbookSeries: string;
    };
    if (!question) {
      res.status(400).json({ error: 'Thiếu dữ liệu câu hỏi cần viết lại.' });
      return;
    }
    const tokens: TokenTelemetry = { promptTokens: 0, candidateTokens: 0, totalTokens: 0 };
    try {
      const cfg = await loadAuthoritativeAiConfig(user.idToken);
      const updatedQuestion = await ExamPipelineService.rewriteSingleQuestion({
        question,
        instruction,
        grade: grade || '10',
        subject: subject || 'toan',
        textbookSeries: textbookSeries || 'Kết nối tri thức với cuộc sống',
        tokensOut: tokens,
        config: cfg,
        idToken: user.idToken,
      });
      res.json({ question: updatedQuestion, tokenUsage: tokens });
    } catch (err) {
      const mapped = mapGeminiErrorResponse(err, true);
      res.status(mapped.status).json(mapped);
    }
  });

  // ===========================================================================
  // PUBLIC REAL-TIME USER EXPERIENCE RATINGS (SSE + JSON fallback when rules not yet deployed)
  // ===========================================================================
  app.get('/api/experience-ratings/config', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = getExperienceRatingConfig();
    res.json({ enabled: cfg.enabled, updatedAt: cfg.updatedAt });
  });

  app.get('/api/experience-ratings', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ratings: listStoredExperienceRatings(),
      enabled: getExperienceRatingConfig().enabled,
    });
  });

  app.get('/api/experience-ratings/stream', (req, res) => {
    const cleanup = attachExperienceRatingsSseClient(res);
    if (!cleanup) {
      res.status(503).json({
        code: 'SSE_CAPACITY_REACHED',
        error: 'Luồng cập nhật trực tiếp đang đầy. Vui lòng thử lại sau ít giây.',
      });
      return;
    }
    req.on('close', cleanup);
  });

  app.get('/api/experience-ratings/:ratingId', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const ratingId = String(req.params.ratingId || '').trim();
    const record = getStoredExperienceRating(ratingId);
    res.json({ rating: record, enabled: getExperienceRatingConfig().enabled });
  });

  app.post('/api/experience-ratings', async (req, res) => {
    const body = (req.body || {}) as Partial<ExperienceRatingInput> & { ratingId?: string };
    let authenticatedUid: string | undefined;

    if (req.headers.authorization?.startsWith('Bearer ')) {
      try {
        const verified = await verifyFirebaseRequest(req);
        if (verified.emailVerified) {
          authenticatedUid = verified.uid;
        }
      } catch {
        // Proceed as unauthenticated guest if token invalid/expired
      }
    }

    const forwardedFor = String(req.headers['x-forwarded-for'] || '').split(',')[0]?.trim();
    const clientIp = forwardedFor || req.socket.remoteAddress || 'unknown';

    const result = saveStoredExperienceRating({
      input: body,
      ratingId: typeof body.ratingId === 'string' ? body.ratingId.trim() : '',
      authenticatedUid,
      clientIp,
    });

    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    res.status(201).json({ rating: result.record });
  });

  // Return clean 404 JSON for unknown /api/* paths instead of falling through to SPA HTML
  app.all('/api/*', (_req, res) => {
    res.status(404).json({
      code: 'API_NOT_FOUND',
      error: 'Đường dẫn API không tồn tại.',
    });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          code: 'PAYLOAD_TOO_LARGE',
          error:
            'Tệp tải lên vượt quá dung lượng cho phép. Vui lòng chọn ảnh ≤ 5MB hoặc PDF/DOCX ≤ 4MB.',
        });
        return;
      }
      if (err.code === 'LIMIT_FILE_COUNT') {
        res.status(400).json({
          code: 'TOO_MANY_FILES',
          error: 'Số lượng tệp gửi lên vượt quá giới hạn cho phép mỗi lượt.',
        });
        return;
      }
      res.status(400).json({
        code: 'UPLOAD_ERROR',
        error: `Lỗi tiếp nhận tệp tải lên (${err.code}). Vui lòng thử lại.`,
      });
      return;
    }

    const bodyErr = err as { type?: string; status?: number; statusCode?: number } | null;
    if (
      bodyErr &&
      (bodyErr.type === 'entity.too.large' || bodyErr.status === 413 || bodyErr.statusCode === 413)
    ) {
      res.status(413).json({
        code: 'PAYLOAD_TOO_LARGE',
        error:
          'Gói dữ liệu gửi lên vượt quá giới hạn máy chủ (413). Hãy nén tệp nhỏ hơn hoặc chia ít trang hơn.',
      });
      return;
    }

    if (
      bodyErr &&
      (bodyErr.type === 'entity.parse.failed' ||
        ((err instanceof SyntaxError || bodyErr.status === 400 || bodyErr.statusCode === 400) &&
          'body' in (err as object)))
    ) {
      res.status(400).json({
        code: 'INVALID_JSON',
        error: 'Dữ liệu JSON gửi lên không đúng cú pháp.',
      });
      return;
    }

    console.error('Unhandled Express API error:', err);
    res.status(500).json({
      error: 'Lỗi máy chủ nội bộ. Vui lòng thử lại sau.',
    });
  });

  return app;
}
