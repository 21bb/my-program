import type * as cocoSsd from '@tensorflow-models/coco-ssd'

let cached: cocoSsd.ObjectDetection | null = null

export async function getCocoModel() {
  if (cached) return cached

  // Lazy-load heavy dependencies to keep initial bundle small.
  await import('@tensorflow/tfjs')
  const coco = await import('@tensorflow-models/coco-ssd')

  cached = await coco.load({ base: 'lite_mobilenet_v2' })
  return cached
}

