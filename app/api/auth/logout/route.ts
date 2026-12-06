import { assertSameOrigin, audit, clearAuthCookie, currentUser, deleteSession, discardRequestBody, jsonNoStore, responseError } from "@/lib/server";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await currentUser(request);
    await deleteSession(request);
    if (user) await audit(request, user.id, "LOGOUT", "USER", user.id, "Đăng xuất hệ thống");
    // Logout never reads the request body; drain it so keep-alive connections
    // are not left desynchronized for the next request.
    await discardRequestBody(request);
    return jsonNoStore({ ok: true }, { headers: { "Set-Cookie": clearAuthCookie() } });
  } catch (error) {
    await discardRequestBody(request);
    return responseError(error);
  }
}
