import { asString } from "./validation";

export const APPLICATION_STATUSES = [
  "pending",
  "in_review",
  "interview_pending",
  "technical_exam",
  "technical_exam_pending",
  "contract_signing",
  "contract_signing_pending",
  "hired",
  "started_job",
  "started_internship",
  "rejected",
  "not_proceeding",
  "quit",
] as const;

export const APPLICATION_STATUS_COUNT_KEYS = [
  "pending",
  "in_review",
  "interview_pending",
  "technical_exam_pending",
  "contract_signing_pending",
  "hired",
  "rejected",
] as const;

export function canonicalApplicationStatus(value: unknown): string {
  const status = asString(value)?.toLowerCase() || "pending";
  switch (status) {
    case "hired":
    case "started_job":
    case "started_internship":
      return "hired";
    case "rejected":
    case "not_proceeding":
    case "quit":
      return "rejected";
    case "technical_exam":
      return "technical_exam_pending";
    case "contract_signing":
      return "contract_signing_pending";
    default:
      return status;
  }
}

export function emptyApplicationStatusCounts(total = 0): Record<string, number> {
  const counts: Record<string, number> = { total };
  for (const status of APPLICATION_STATUS_COUNT_KEYS) counts[status] = 0;
  return counts;
}

export function feedbackTime(feedback: { created_at?: string | null }): number {
  const time = typeof feedback.created_at === "string" ? Date.parse(feedback.created_at) : NaN;
  return Number.isFinite(time) ? time : 0;
}
