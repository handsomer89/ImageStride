// MediaPipe creates its own WebGL context in the worker. Checking the main
// window's renderer would not tell us whether this delegate is accelerated.
export function hardwareDelegate() {
  let gl: WebGL2RenderingContext | null = null
  try {
    gl = new OffscreenCanvas(1, 1).getContext('webgl2', { failIfMajorPerformanceCaveat: true })
    const info = gl?.getExtension('WEBGL_debug_renderer_info')
    if (!gl || !info) return false
    const name = gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
    return (
      typeof name === 'string' &&
      !!name.trim() &&
      !/swiftshader|llvmpipe|softpipe|warp\b|software|basic render|lavapipe/i.test(name)
    )
  } catch {
    return false
  } finally {
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
