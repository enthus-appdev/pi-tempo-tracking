/** Customer-visible projects must never receive automatic agent worklogs. */
export function isNeverAutologTicket(ticket: unknown): boolean {
  return typeof ticket === "string" && ticket.split("-", 1)[0].toUpperCase() === "ESD";
}
