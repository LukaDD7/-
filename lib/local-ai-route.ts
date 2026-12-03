export function localAIRoute(request: Request, handler: () => Response | Promise<Response>): Response | Promise<Response> {
  const hostname = new URL(request.url).hostname;
  if (process.env.NODE_ENV !== 'development' || !['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) {
    return Response.json({ error: '接口不存在' }, { status: 404 });
  }
  return handler();
}
