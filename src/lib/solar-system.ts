import {
	AstroTime, Body, GeoMoon, HelioVector, Illumination, MoonPhase,
	RotateVector, Rotation_EQJ_ECL, SiderealTime, Vector,
} from 'astronomy-engine';

export const DAY_MS = 86_400_000;
export const AU_KM = 149_597_870.7;
export const MIN_TIME = Date.UTC(1900, 0, 1);
export const MAX_TIME = Date.UTC(2100, 11, 31, 23, 59, 59);
export type Point3 = [number, number, number];

const rotation = Rotation_EQJ_ECL();
const j2000 = new AstroTime(0);

function toScene(vector: ReturnType<typeof HelioVector>): Point3 {
	const ecliptic = RotateVector(rotation, vector);
	return [ecliptic.x, ecliptic.z, -ecliptic.y];
}

export function starDirection(raHours: number, decDegrees: number): Point3 {
	const ra = raHours * Math.PI / 12;
	const dec = decDegrees * Math.PI / 180;
	return toScene(new Vector(Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec), j2000));
}

export function earthPosition(date: Date): Point3 {
	return toScene(HelioVector(Body.Earth, date)).map((value) => value * 18) as Point3;
}

export function moonOffset(date: Date): Point3 {
	return toScene(GeoMoon(date)).map((value) => value * AU_KM / 384_400 * 3) as Point3;
}

export function solarState(date: Date) {
	const earth = earthPosition(date);
	const offset = moonOffset(date);
	const illumination = Illumination(Body.Moon, date);
	return {
		earth,
		moon: earth.map((value, index) => value + offset[index]) as Point3,
		sunDistanceAU: HelioVector(Body.Earth, date).Length(),
		moonDistanceKM: GeoMoon(date).Length() * AU_KM,
		illuminated: illumination.phase_fraction,
		phase: MoonPhase(date),
		earthRotation: SiderealTime(date) * Math.PI / 12,
	};
}

export function moonPhaseIndex(angle: number): number {
	return Math.floor(((angle % 360 + 360) % 360 + 22.5) / 45) % 8;
}

export function parseTime(value: string): number | null {
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value)) return null;
	const time = Date.parse(`${value}Z`);
	if (!Number.isFinite(time) || time < MIN_TIME || time > MAX_TIME) return null;
	return new Date(time).toISOString().slice(0, value.length) === value ? time : null;
}
