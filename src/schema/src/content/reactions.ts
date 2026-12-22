import { z } from 'zod';

const hitReactionTypes = ['vaporize', 'melt', 'aggravate', 'spread'] as const;
export const directLunarFamilies = ['lunar-charged', 'lunar-bloom', 'lunar-crystallize'] as const;
export const hitReactionSchema = z.object({
  type: z.enum(hitReactionTypes),
  trigger: z.literal('record-owner').nullable(),
}).strict();
type HitReaction = z.infer<typeof hitReactionSchema>;
export type HitReactionType = HitReaction['type'];
