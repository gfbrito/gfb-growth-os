// PROVISÓRIA, não capturada; trocar pela captura real (V3.12)
// Data: 2026-12-15 | Origem: escrita à mão | Graph API: v22.0

export const error190ApiResponse = {
  status: 401,
  body: {
    error: {
      message: "Error validating access token: Session has expired.",
      type: "OAuthException",
      code: 190,
      error_subcode: 463,
      fbtrace_id: "fbtrace-example-190",
    },
  },
} as const;
