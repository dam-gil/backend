import { PlaceCoordinateStatus } from '@prisma/client';

export interface PlaceCoordinateQuality {
  status: PlaceCoordinateStatus;
  isSearchable: boolean;
}

export const KOREA_LAT_RANGE: [number, number] = [33.0, 39.0];
export const KOREA_LNG_RANGE: [number, number] = [124.0, 132.0];

export function evaluatePlaceCoordinate(
  lat: number | null | undefined,
  lng: number | null | undefined,
): PlaceCoordinateQuality {
  if (
    lat == null ||
    lng == null ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng)
  ) {
    return {
      status: PlaceCoordinateStatus.MISSING_COORDINATE,
      isSearchable: false,
    };
  }

  if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) {
    return {
      status: PlaceCoordinateStatus.ZERO_COORDINATE,
      isSearchable: false,
    };
  }

  const [minLat, maxLat] = KOREA_LAT_RANGE;
  const [minLng, maxLng] = KOREA_LNG_RANGE;

  const isValidKoreaCoordinate =
    lat >= minLat &&
    lat <= maxLat &&
    lng >= minLng &&
    lng <= maxLng;

  if (isValidKoreaCoordinate) {
    return {
      status: PlaceCoordinateStatus.VALID,
      isSearchable: true,
    };
  }

  const isSwappedSuspected =
    lng >= minLat &&
    lng <= maxLat &&
    lat >= minLng &&
    lat <= maxLng;

  if (isSwappedSuspected) {
    return {
      status: PlaceCoordinateStatus.SWAPPED_SUSPECTED,
      isSearchable: false,
    };
  }

  return {
    status: PlaceCoordinateStatus.OUT_OF_RANGE,
    isSearchable: false,
  };
}