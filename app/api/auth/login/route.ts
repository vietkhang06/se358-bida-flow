import { handleLoginPost } from "@/lib/login-service";

export async function POST(request: Request) {
  return handleLoginPost(request);
}
