import { z } from 'zod';

/** One suggested profile on a member or team page (LAB-3730): a name, a picture and one line of text to link with. */
export const ProfileSuggestionSchema = z.object({
  uid: z.string(),
  name: z.string(),
  image: z.string().nullable(),
  /** Member: `<role> · <team name>`. Team: the short description as plain text. `''` when there is nothing to say. */
  subtitle: z.string(),
});

/** `GET /v1/members/:uid/suggestions` and `GET /v1/teams/:uid/suggestions`: 0 to 3 items, best first. */
export const ProfileSuggestionsResponseSchema = z.object({
  items: z.array(ProfileSuggestionSchema).max(3),
});

export type ProfileSuggestion = z.infer<typeof ProfileSuggestionSchema>;
export type ProfileSuggestionsResponse = z.infer<typeof ProfileSuggestionsResponseSchema>;
