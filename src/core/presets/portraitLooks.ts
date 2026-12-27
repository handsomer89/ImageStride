import { defaultRegion } from '../../engine/masks/semantic.ts'
import { detail, light, recipe } from './lookRecipe.ts'

// Keep the original recipe and name so existing favorites still work. It
// deliberately leaves face proportions and body shape alone in group shots.
export const groupPortrait = recipe(
  '合照自然精修',
  { exposure: 0.18, highlights: -20, shadows: 18, blacks: -3, vibrance: 6, even: 7, brighten: 4 },
  {
    softExposure: true,
    develop: detail({ luminance: 15, colorNoise: 25, amount: 22, masking: 69 }),
    portrait: {
      skinBalance: 21,
      skinRedness: 18,
      skinYellow: 12,
      skinLift: 14,
      acne: 23,
      spots: 9,
      textureKeep: 72,
      frequency: 14,
      highFrequency: 7,
      darkCircles: 11,
      oilControl: 14,
      eyesLight: 8,
      toothTone: 8,
    },
    repair: { mode: 'classic', protect: true },
    semantic: [
      {
        ...defaultRegion,
        bits: 2,
        exposure: 0.05,
        contrast: 4,
        saturation: -2,
        feather: 12,
        opacity: 66,
        hairTexture: 28,
        hairGloss: 22,
      },
    ],
    garment: { neutral: 17, white: 11, dark: 11, wrinkles: 19, texture: 9 },
    lighting: light('fill', 13),
  },
)

export const gentleSkin = recipe(
  '轻修留纹',
  { even: 16, brighten: 7 },
  { portrait: { frequency: 26, lowFrequency: 11, highFrequency: 14, neutralGray: 13 } },
)
