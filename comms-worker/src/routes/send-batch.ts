import { Env } from "../env";
import { verifyAuth } from "../auth";
import { jsonResp } from "../cors";
import { validateAttachments } from "../attachment-validation";

export async function handleSendBatch(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (!(await verifyAuth(request, env))) {
    return jsonResp({ error: "Unauthorized" }, 401, origin);
  }

  try {
    const body = await request.json() as {
      subject?: string;
      html?: string;
      text?: string;
      toList?: string[];
      project?: "cms" | "shared";
      campaignId?: string;
      recipientIds?: string[];
      from?: string;
      replyTo?: string;
      attachments?: unknown;
    };

    if (!body.subject || !body.html) {
      return jsonResp({ error: "Missing required fields: subject, html" }, 400, origin);
    }

    if (!body.toList?.length && !body.campaignId) {
      return jsonResp(
        { error: "Missing recipients: provide toList or campaignId" },
        400,
        origin,
      );
    }

    const attachments = validateAttachments(body.attachments);
    if (!attachments.ok) {
      return jsonResp({ error: attachments.error }, attachments.status, origin);
    }

    const message = {
      kind: "campaign" as const,
      subject: body.subject,
      html: body.html,
      text: body.text,
      toList: body.toList,
      project: body.project || "shared",
      campaignId: body.campaignId,
      recipientIds: body.recipientIds,
      from: body.from,
      replyTo: body.replyTo,
      attachments: attachments.attachments,
    };

    await env.EMAIL_QUEUE.send(message);

    return jsonResp({ success: true, queued: true }, 200, origin);
  } catch (error) {
    console.error("Batch enqueue error:", error);
    return jsonResp({ error: "Failed to queue batch" }, 500, origin);
  }
}
