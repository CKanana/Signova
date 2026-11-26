export type SignPoseCoordinate = number | null;

export interface SignPoseFrame {
  pose: string;
  p: SignPoseCoordinate[];
}

export interface SignPoseDroppedLetter {
  letter: string;
  word: string;
}

export interface SignPoseSequence {
  status: "ok";
  text: string;
  glosses: string[];
  droppedWords: string[];
  droppedLetters?: SignPoseDroppedLetter[];
  fps: number;
  durationMs: number;
  frameCount: number;
  transitionFrames: number;
  joints: string[];
  frames: SignPoseFrame[];
  coordinateSpace: "signbridge_normalized";
  source: "signbridge";
}

export interface SignPoseResponse {
  pose: SignPoseSequence;
}

/**
 * Returned with HTTP 202 while the backend waits out a SignBridge rate limit
 * in the background. Clients should wait `retryAfterMs` and poll again.
 */
export interface SignPosePendingResponse {
  status: "pending";
  retryAfterMs: number;
  /** Why the server is still working. Useful for diagnosing a stuck client. */
  reason?: "rate_limited" | "retrying";
}

export type SignPoseLookupResponse = SignPoseResponse | SignPosePendingResponse;
