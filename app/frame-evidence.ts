/** An evidence image for one scored frame, encoded at most once and only if
 * something asks for it.
 *
 * The loop scores ~10 frames a second and almost none of them raise an event,
 * so encoding a JPEG for every one of them spent main-thread time and garbage
 * on images nobody read. The pixels live in a canvas the next cycle redraws,
 * so the image can only be taken while that canvas still holds the frame the
 * decision was made on: after that it reads `undefined`, never a later frame
 * passed off as the evidence for this one. A render that throws (a tainted
 * canvas) also reads `undefined`; losing the image must not lose the alert. */
export function lazyFrameImage(
  render: () => string | undefined,
  isCurrent: () => boolean,
): () => string | undefined {
  let settled = false;
  let image: string | undefined;
  return () => {
    if (settled) return image;
    if (!isCurrent()) return undefined;
    settled = true;
    try { image = render(); }
    catch { image = undefined; }
    return image;
  };
}

/** The getter for a frame image that was not requested at all. */
export const NO_FRAME_IMAGE: () => undefined = () => undefined;
