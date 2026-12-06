import { discardRequestBody } from "@/lib/server";
import { handleLoginPost } from "@/lib/login-service";

export async function POST(request: Request) {
  try {
    return await handleLoginPost(request);
  } finally {
    await discardRequestBody(request);
  }
}
