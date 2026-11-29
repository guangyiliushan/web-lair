export interface MapPoint {
	longitude: number;
	latitude: number;
}

export interface MapCamera {
	bounds?: [[number, number], [number, number]];
	center: [number, number];
	zoom: number;
}

/**
 * Camera for a photo set.
 *
 * WHY the antimeridian branch exists: a naive min/max over a set that
 * crosses the date line (170 and -170) spans ~345 degrees, so fitting those
 * bounds zooms the whole world out to frame a sliver of the Pacific. The
 * minimal box is the shifted arc (every negative longitude plus 360), which
 * spans 20 degrees here. MapLibre's bounds fitting does not wrap across the
 * date line, so the crossing case sets center+zoom instead of bounds.
 */
export function mapCamera(points: readonly MapPoint[]): MapCamera {
	if (points.length === 0) return { bounds: undefined, center: [0, 20], zoom: 1 };

	const first = points[0]!;
	if (points.length === 1) {
		return { bounds: undefined, center: [first.longitude, first.latitude], zoom: 10 };
	}

	const longitudes = points.map((point) => point.longitude);
	const latitudes = points.map((point) => point.latitude);
	const minLng = Math.min(...longitudes);
	const maxLng = Math.max(...longitudes);
	const minLat = Math.min(...latitudes);
	const maxLat = Math.max(...latitudes);
	const centerLat = (minLat + maxLat) / 2;

	if (maxLng - minLng <= 180) {
		return {
			bounds: [
				[minLng, minLat],
				[maxLng, maxLat]
			],
			center: [(minLng + maxLng) / 2, centerLat],
			zoom: 1
		};
	}

	const shifted = longitudes.map((lng) => (lng < 0 ? lng + 360 : lng));
	const minShift = Math.min(...shifted);
	const maxShift = Math.max(...shifted);
	const shiftMid = (minShift + maxShift) / 2;
	// 180 stays 180: the shifted midpoint is only unwrapped past the date line.
	const centerLng = shiftMid > 180 ? shiftMid - 360 : shiftMid;
	const span = maxShift - minShift;
	const zoom = Math.min(12, Math.max(1, Math.log2(720 / span)));

	return { bounds: undefined, center: [centerLng, centerLat], zoom };
}
