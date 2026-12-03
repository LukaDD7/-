import { llmResponse } from '@/lib/llm-service';
import { localAIRoute } from '@/lib/local-ai-route';
export const dynamic='force-dynamic';
export async function GET(request:Request){return localAIRoute(request,()=>llmResponse(request,process.env));}
export async function POST(request:Request){return localAIRoute(request,()=>llmResponse(request,process.env));}
