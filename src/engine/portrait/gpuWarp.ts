import type { Edit } from '../../core/model.ts'
import { previewMesh, type previewTrace } from './previewMesh.ts'

// One immutable, opaque plate per gesture. The two bounded streams describe
// regular mesh cells and the exact CPU colours of mixed protection edges.
export function portraitPass(
  gl: WebGL2RenderingContext, canvas: OffscreenCanvas, source: ImageData,
  shader: { use(): void; uniform(name: string): WebGLUniformLocation | null; dispose(): void },
) {
  const { width, height } = source
  const texture = gl.createTexture()
  const mesh = gl.createVertexArray(), points = gl.createVertexArray()
  const geometry = gl.createBuffer(), colors = gl.createBuffer()
  const cells = new Float32Array(4096 * 10)
  const bytes = new Uint8Array(16384 * 8)
  const xy = new Uint16Array(bytes.buffer)
  function dispose() {
    gl.bindVertexArray(null)
    gl.bindBuffer(gl.ARRAY_BUFFER, null)
    gl.useProgram(null)
    gl.deleteVertexArray(mesh)
    gl.deleteVertexArray(points)
    gl.deleteBuffer(geometry)
    gl.deleteBuffer(colors)
    gl.deleteTexture(texture)
    shader.dispose()
    canvas.width = canvas.height = 1
  }
  try {
    if (!texture || !mesh || !points || !geometry || !colors) throw Error('无法分配形变缓冲')
    canvas.width = width
    canvas.height = height
    if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) throw Error('形变画布尺寸不足')
    gl.disable(gl.DITHER)
    gl.activeTexture(gl.TEXTURE10)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, source.data)
    gl.bindVertexArray(mesh)
    gl.bindBuffer(gl.ARRAY_BUFFER, geometry)
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(i)
      gl.vertexAttribPointer(i, i ? 4 : 2, gl.FLOAT, false, 40, [0, 8, 24][i])
      gl.vertexAttribDivisor(i, 1)
    }
    gl.bindVertexArray(points)
    gl.bindBuffer(gl.ARRAY_BUFFER, colors)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.UNSIGNED_SHORT, false, 8, 0)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 8, 4)
    gl.bindVertexArray(null)
    shader.use()
    gl.uniform1i(shader.uniform('plate'), 10)
    gl.uniform2f(shader.uniform('size'), width, height)
  } catch (error) {
    dispose()
    throw error
  }

  function draw(edit: Edit, trace: NonNullable<ReturnType<typeof previewTrace>>) {
    shader.use()
    const mode = shader.uniform('mode')
    const guarded = edit.guard?.enabled && edit.guard.strength > 0
    gl.uniform1f(shader.uniform('epsilon'), guarded ? 1 / 512 : 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, width, height)
    gl.uniform1i(mode, 0)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    let n = 0, m = 0
    function flushCells() {
      if (!n) return
      gl.uniform1i(mode, 1)
      gl.bindVertexArray(mesh)
      gl.bindBuffer(gl.ARRAY_BUFFER, geometry)
      gl.bufferData(gl.ARRAY_BUFFER, cells, gl.STREAM_DRAW, 0, n)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n / 10)
      n = 0
    }
    function flushPoints() {
      if (!m) return
      gl.uniform1i(mode, 2)
      gl.bindVertexArray(points)
      gl.bindBuffer(gl.ARRAY_BUFFER, colors)
      gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STREAM_DRAW, 0, m)
      gl.drawArrays(gl.POINTS, 0, m / 8)
      m = 0
    }
    const used = previewMesh(source, edit, (x, y, step, top, bottom, k) => {
      if (!n) gl.uniform1f(shader.uniform('span'), step)
      cells[n++] = x
      cells[n++] = y
      for (let i = 0; i < 4; i++) cells[n++] = top[k + i]
      for (let i = 0; i < 4; i++) cells[n++] = bottom[k + i]
      if (n === cells.length) flushCells()
    }, (x, y, rgba) => {
      xy[m / 2] = x
      xy[m / 2 + 1] = y
      bytes.set(rgba, m + 4)
      m += 8
      if (m === bytes.length) flushPoints()
    }, trace)
    flushCells()
    flushPoints()
    gl.bindVertexArray(null)
    gl.bindBuffer(gl.ARRAY_BUFFER, null)
    return used
  }
  return { gl, source, dispose, draw }
}
