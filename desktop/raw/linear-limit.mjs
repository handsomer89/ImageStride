// Six packed bytes per pixel. Include optical margins on nominal 96 MP
// sensors (e.g. 12008 × 8008), independently of automatic HD thresholds.
export const maxLinearBytes = 576 * 1024 * 1024
