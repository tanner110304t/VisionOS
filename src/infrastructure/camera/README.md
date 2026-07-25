# `infrastructure/camera`

This folder is intentionally empty of implementation.

## Why it exists

It reserves the single location where a camera capture pipeline may live, so that
adding one later is a contained change rather than a rewrite. Everything the rest
of the application knows about camera-derived signals is expressed as interfaces
in [`src/core/sensors/index.ts`](../../core/sensors/index.ts):

- `PresenceSensor`
- `BlinkSensor`
- `ViewingDistanceSensor`
- `HeadPoseSensor`

No domain, IPC, or UI code imports anything from this folder today.

## Rules any future implementation must follow

1. **Separate opt-in.** A camera may only be opened after the user explicitly
   enables camera features _and_ grants operating-system permission. Enabling
   monitoring must never imply enabling the camera.
2. **No frame retention.** Frames are processed in memory and discarded. No
   frame, thumbnail, crop, or encoded clip may be written to disk, and no frame
   may cross the IPC boundary into the main process.
3. **Derived signals only.** Only small numeric summaries (a blink count, a
   distance band, a confidence value) may leave this layer.
4. **No network.** No model download at runtime, no remote inference. Any model
   must be bundled with the application.
5. **Visible and revocable.** While the camera is active the application must
   show it, and stopping must fully release the device.
6. **Replaceable.** The chosen vision library must stay behind the sensor
   interfaces. No other module may import it.

See [`docs/privacy-model.md`](../../../docs/privacy-model.md) for the full
rationale.
