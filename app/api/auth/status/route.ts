import { currentUser, jsonNoStore, queryOne, responseError } from "@/lib/server";

export async function GET(request: Request) {
  try {
    const count = await queryOne<{ count: number }>("SELECT COUNT(*) AS count FROM users");
    return jsonNoStore({ initialized: Number(count?.count ?? 0) > 0, user: await currentUser(request) }, { headers: { Vary: "Cookie" } });
  } catch (error) { return responseError(error); }
}
