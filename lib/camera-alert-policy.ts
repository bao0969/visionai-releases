export type CameraPhotoAlert = 'falling' | 'knife_holder' | 'sitting_phone';
export type UrgentCameraAlert = Exclude<CameraPhotoAlert, 'sitting_phone'>;

export function isUrgentCameraAlert(behavior: unknown): behavior is UrgentCameraAlert {
  return behavior === 'falling' || behavior === 'knife_holder';
}

export function isCameraPhotoAlert(behavior: unknown): behavior is CameraPhotoAlert {
  return isUrgentCameraAlert(behavior) || behavior === 'sitting_phone';
}
