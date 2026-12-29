export const MIN_COMMENT_LENGTH = 1;
export const MAX_COMMENT_LENGTH = 5000;

/**
 * The path that opens a lesson at one Discussion or Reply. If the comment is
 * gone, the lesson opens as usual.
 *
 * A search parameter rather than a hash: React Router doesn't reload the lesson
 * when only the hash changes, so someone already on it wouldn't get a Reply
 * posted since.
 */
export function commentLink(
  courseSlug: string,
  lessonId: number,
  commentId: number
) {
  return `/courses/${courseSlug}/lessons/${lessonId}?comment=${commentId}`;
}
