import { z } from "zod";

export const testDateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("instant"), at: z.iso.datetime({ offset: true }) }).strict(),
  z.object({ kind: z.literal("date"), date: z.iso.date() }).strict(),
  z.object({ kind: z.literal("unknown") }).strict(),
]);

export const topicsSchema = z.array(z.string().max(120)).max(12);
