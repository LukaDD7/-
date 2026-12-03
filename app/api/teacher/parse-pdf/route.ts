import { teacherPdfResponse } from '@/lib/teacher-llm-service';
import { localAIRoute } from '@/lib/local-ai-route';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) { return localAIRoute(request, () => teacherPdfResponse(request, process.env)); }
export async function POST(request: Request) { return localAIRoute(request, () => teacherPdfResponse(request, process.env)); }
