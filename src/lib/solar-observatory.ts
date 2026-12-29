import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { starfieldTexture } from './starfield';
import {
	DAY_MS, MIN_TIME, MAX_TIME, earthPosition, moonOffset,
	moonPhaseIndex, parseTime, solarState, solarTerms, type Point3,
} from './solar-system';

type View = 'system' | 'earth' | 'moon';

const phases = {
	en: ['New Moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full Moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'],
	zh: ['新月', '娥眉月', '上弦月', '盈凸月', '满月', '亏凸月', '下弦月', '残月'],
};

// The eight principal terms; the other sixteen are drawn as unnamed marks so the labels stay readable.
const principalTerms = [
	{ longitude: 315, names: ['Start of Spring', '立春'] },
	{ longitude: 0, names: ['Vernal Equinox', '春分'] },
	{ longitude: 45, names: ['Start of Summer', '立夏'] },
	{ longitude: 90, names: ['Summer Solstice', '夏至'] },
	{ longitude: 135, names: ['Start of Autumn', '立秋'] },
	{ longitude: 180, names: ['Autumnal Equinox', '秋分'] },
	{ longitude: 225, names: ['Start of Winter', '立冬'] },
	{ longitude: 270, names: ['Winter Solstice', '冬至'] },
];
const TERM_COLOR = '#f0be80';
const TERM_FONT = 11;

function labelTexture(text: string, color: string, dashed = false, font = 13) {
	const canvas = document.createElement('canvas');
	const context = canvas.getContext('2d')!;
	context.font = `${font}px monospace`;
	const width = Math.ceil(context.measureText(text).width) + 18;
	const height = font + 11;
	canvas.width = width * 4;
	canvas.height = height * 4;
	context.scale(4, 4);
	context.font = `${font}px monospace`;
	context.fillStyle = '#171522ee';
	context.beginPath();
	context.roundRect(0.5, 0.5, width - 1, height - 1, 4);
	context.fill();
	context.strokeStyle = color;
	context.lineWidth = 1;
	if (dashed) context.setLineDash([4, 3]);
	context.stroke();
	context.fillStyle = color;
	context.textAlign = 'center';
	context.textBaseline = 'middle';
	context.fillText(text, width / 2, height / 2 + 0.5);
	const texture = new THREE.CanvasTexture(canvas);
	texture.colorSpace = THREE.SRGBColorSpace;
	texture.generateMipmaps = false;
	texture.minFilter = THREE.LinearFilter;
	return texture;
}

function makeScene(host: HTMLElement, requestRender: () => void) {
	const canvas = host.querySelector<HTMLCanvasElement>('canvas')!;
	const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
	const scene = new THREE.Scene();
	let initializedControls: OrbitControls | undefined;
	let controlsChange: (() => void) | undefined;
	let observer: ResizeObserver | undefined;
	const events = new AbortController();
	let disposed = false;
	const dispose = () => {
		if (disposed) return;
		disposed = true;
		events.abort();
		host.dataset.cameraMotion = 'idle';
		observer?.disconnect();
		if (controlsChange) initializedControls?.removeEventListener('change', controlsChange);
		initializedControls?.dispose();
		if (scene.background instanceof THREE.Texture) scene.background.dispose();
		scene.background = null;
		scene.traverse((object) => {
			if (object instanceof THREE.Mesh || object instanceof THREE.Sprite || object instanceof THREE.Line) {
				object.geometry.dispose();
				const materials = Array.isArray(object.material) ? object.material : [object.material];
				for (const material of materials) {
					if ('map' in material && material.map instanceof THREE.Texture) material.map.dispose();
					material.dispose();
				}
			}
		});
		renderer.dispose();
	};

	try {
		renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
		scene.background = starfieldTexture();
		const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 1500);
		const controls = new OrbitControls(camera, canvas);
		initializedControls = controls;
		controls.enablePan = false;
		controls.minDistance = 5;
		controls.maxDistance = 180;
		// Vertical swipes scroll the page; one finger orbits horizontally, two fingers tilt and pinch.
		controls.touches.ONE = null;
		controls.touches.TWO = THREE.TOUCH.DOLLY_ROTATE;
		canvas.style.touchAction = 'pan-y';
		canvas.addEventListener('touchmove', (event) => {
			if (event.touches.length > 1) event.preventDefault();
		}, { passive: false, signal: events.signal });

		const textureLoader = new THREE.TextureLoader();
		const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
		const surfaceTexture = (body: 'sun' | 'earth' | 'moon') => {
			const texture = textureLoader.load(`/images/orbital-observatory/${body}.webp`, (loaded) => {
				if (disposed) loaded.dispose();
				else requestRender();
			});
			texture.colorSpace = THREE.SRGBColorSpace;
			texture.anisotropy = anisotropy;
			return texture;
		};
		const sun = new THREE.Mesh(new THREE.SphereGeometry(2.7, 96, 64), new THREE.MeshBasicMaterial({ map: surfaceTexture('sun') }));
		const earth = new THREE.Mesh(new THREE.SphereGeometry(0.9, 96, 64), new THREE.MeshStandardMaterial({ map: surfaceTexture('earth'), roughness: 0.9 }));
		const earthAxis = new THREE.Group();
		earthAxis.rotation.x = -23.44 * Math.PI / 180;
		earthAxis.add(earth);
		const rotationAxis = new THREE.Group();
		const axisMaterial = new THREE.MeshBasicMaterial({ color: '#f0a4ce' });
		rotationAxis.add(new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 3.2, 8), axisMaterial));
		const northArrow = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.2, 12), axisMaterial);
		northArrow.position.y = 1.7;
		rotationAxis.add(northArrow);
		const equator = new THREE.Mesh(new THREE.TorusGeometry(0.93, 0.018, 8, 96), new THREE.MeshBasicMaterial({ color: '#79d9df' }));
		equator.rotation.x = Math.PI / 2;
		earthAxis.add(rotationAxis, equator);
		const moon = new THREE.Mesh(new THREE.SphereGeometry(0.28, 64, 48).rotateY(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: surfaceTexture('moon'), roughness: 1 }));
		const sunlight = new THREE.DirectionalLight('#fff3d8', 3);
		scene.add(sun, earthAxis, moon, sunlight, new THREE.AmbientLight('#a5b1d5', 0.35));

		const earthOrbit = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#b68b58', transparent: true, opacity: 0.65 }));
		const moonOrbit = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#708fac', transparent: true, opacity: 0.7 }));
		scene.add(earthOrbit, moonOrbit);
		const eclipticAxes = new THREE.Group();
		const coordinateLength = 16;
		const coordinateLabels = new THREE.Group();
		const bodyLabels = new THREE.Group();
		const makeLabel = (text: string, color: string, dashed = false, font = 13) => {
			const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
				map: labelTexture(text, color, dashed, font),
				depthTest: true, depthWrite: false, sizeAttenuation: false, toneMapped: false,
			}));
			sprite.frustumCulled = false;
			return sprite;
		};
		const coordinateDirections = [
			{ axis: 'x', direction: new THREE.Vector3(1, 0, 0), length: 28, color: '#ff927e' },
			{ axis: 'y', direction: new THREE.Vector3(0, 0, -1), length: 28, color: '#9bdd9c' },
			{ axis: 'z', direction: new THREE.Vector3(0, 1, 0), length: coordinateLength, color: '#aeb9ff' },
		];
		for (const { direction, length, color } of coordinateDirections) {
			eclipticAxes.add(new THREE.ArrowHelper(direction, new THREE.Vector3(), length, color, 0.8, 0.4));
			const negative = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), direction.clone().multiplyScalar(-length)]), new THREE.LineDashedMaterial({ color, dashSize: 0.6, gapSize: 0.4, transparent: true, opacity: 0.55 }));
			negative.computeLineDistances();
			eclipticAxes.add(negative);
		}
		scene.add(eclipticAxes, coordinateLabels, bodyLabels);
		const labels = [
			{ object: sun, radius: 2.7, names: ['Sun', '太阳'], color: '#ffd49b' },
			{ object: earth, radius: 0.9, names: ['Earth', '地球'], color: '#b3e0e9' },
			{ object: moon, radius: 0.28, names: ['Moon', '月球'], color: '#e2ddeb' },
		].map((label) => {
			const sprite = makeLabel(label.names[0], label.color);
			sprite.center.set(0.5, 0);
			bodyLabels.add(sprite);
			return { ...label, sprite };
		});
		const axisLabels = coordinateDirections.flatMap(({ axis, direction, length, color }) => [1, -1].map((sign) => {
			const sprite = makeLabel(`${sign === 1 ? '+' : '−'}${axis.toUpperCase()}`, color, sign === -1);
			coordinateLabels.add(sprite);
			return { direction: direction.clone().multiplyScalar((length + 1.2) * sign), sprite };
		}));
		const termMarks = new THREE.Group();
		const termTicks = Array.from({ length: 24 }, (_, index) => {
			const tick = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: TERM_COLOR }));
			termMarks.add(tick);
			return { longitude: index * 15, tick };
		});
		const termLabels = principalTerms.map(({ longitude, names }) => {
			const sprite = makeLabel(names[0], TERM_COLOR, false, TERM_FONT);
			termMarks.add(sprite);
			return { longitude, names, sprite };
		});
		scene.add(termMarks);
		let termsYear = NaN;
		const placeTerms = (year: number) => {
			termsYear = year;
			const positions = new Map(solarTerms(year).map((term) => [term.longitude, new THREE.Vector3(...earthPosition(new Date(term.time)))]));
			for (const { longitude, tick } of termTicks) {
				const position = positions.get(longitude);
				tick.visible = position !== undefined;
				if (!position) continue;
				tick.geometry.dispose();
				tick.geometry = new THREE.BufferGeometry().setFromPoints([position.clone().multiplyScalar(0.955), position.clone().multiplyScalar(1.045)]);
			}
			for (const { longitude, sprite } of termLabels) {
				const position = positions.get(longitude);
				sprite.visible = position !== undefined;
				if (position) sprite.position.copy(position).setLength(position.length() + 4.2);
			}
		};
		const sprites = [...labels, ...axisLabels, ...termLabels].map(({ sprite }) => sprite);
		let view: View = 'system';
		let orbitDay = '';
		let labelLanguage = 'en';
		const raycaster = new THREE.Raycaster();
		const pointer = new THREE.Vector2();
		const bodies = [sun, earth, moon];
		const bodyViews: View[] = ['system', 'earth', 'moon'];
		const focusPosition = () => view === 'moon' ? moon.position : view === 'earth' ? earthAxis.position : sun.position;

		const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
		let updatingControls = false;
		let transition: {
			started: number; duration: number; targetOffset: THREE.Vector3;
			from: THREE.Spherical; to: THREE.Spherical; framing: boolean;
		} | undefined;
		const minDistance = () => view === 'moon' ? 0.8 : 5;
		const cameraOffset = () => new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
		const syncControls = () => {
			updatingControls = true;
			controls.update();
			updatingControls = false;
		};
		const stopTransition = () => {
			if (transition && transition.targetOffset.lengthSq() > 0) {
				// Finish re-centering so an interrupted view change never leaves the camera between bodies.
				const remaining = focusPosition().clone().sub(controls.target);
				controls.target.add(remaining);
				camera.position.add(remaining);
			}
			transition = undefined;
			host.dataset.cameraMotion = 'idle';
			controls.minDistance = Math.min(minDistance(), camera.position.distanceTo(controls.target));
		};
		function animateCamera(to: THREE.Spherical, duration: number, animate = true, framing = transition?.framing ?? false) {
			to.radius = THREE.MathUtils.clamp(to.radius, minDistance(), controls.maxDistance);
			to.makeSafe();
			const from = cameraOffset();
			to.theta = from.theta + Math.atan2(Math.sin(to.theta - from.theta), Math.cos(to.theta - from.theta));
			if (!animate || reducedMotion.matches) {
				stopTransition();
				controls.minDistance = minDistance();
				controls.target.copy(focusPosition());
				camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(to));
				syncControls();
			} else {
				transition = { started: performance.now(), duration, targetOffset: controls.target.clone().sub(focusPosition()), from, to, framing };
				controls.minDistance = Math.min(minDistance(), from.radius);
				host.dataset.cameraMotion = 'moving';
			}
			requestRender();
		}
		function advanceCamera(timestamp: number) {
			if (!transition) return;
			const progress = reducedMotion.matches ? 1 : THREE.MathUtils.clamp((timestamp - transition.started) / transition.duration, 0, 1);
			const eased = progress * progress * (3 - 2 * progress);
			const { from, to, targetOffset } = transition;
			const spherical = new THREE.Spherical(
				Math.exp(THREE.MathUtils.lerp(Math.log(from.radius), Math.log(to.radius), eased)),
				THREE.MathUtils.lerp(from.phi, to.phi, eased),
				THREE.MathUtils.lerp(from.theta, to.theta, eased),
			);
			controls.target.copy(focusPosition()).addScaledVector(targetOffset, 1 - eased);
			camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(progress === 1 ? to : spherical));
			syncControls();
			if (progress === 1) {
				stopTransition();
				controls.minDistance = minDistance();
			}
		}
		controlsChange = () => {
			if (!updatingControls) stopTransition();
			requestRender();
		};
		controls.addEventListener('change', controlsChange);
		// Mouse drags stop the transition on pointerdown; touch gestures stop it once they move.
		canvas.addEventListener('pointerdown', (event) => {
			if (event.pointerType !== 'touch') stopTransition();
		}, { capture: true, signal: events.signal });
		// OrbitControls ignores one finger, so horizontal swipes are orbited here while pan-y leaves vertical swipes to the page.
		let orbitPointer: number | undefined;
		let orbitStart = { x: 0, y: 0 };
		let orbitLastX = 0;
		let orbiting = false;
		canvas.addEventListener('pointerdown', (event) => {
			if (event.pointerType !== 'touch') return;
			if (event.isPrimary) {
				orbitPointer = event.pointerId;
				orbitStart = { x: event.clientX, y: event.clientY };
				orbitLastX = event.clientX;
				orbiting = false;
			} else {
				orbitPointer = undefined;
			}
		}, { signal: events.signal });
		canvas.addEventListener('pointermove', (event) => {
			if (event.pointerId !== orbitPointer) return;
			const totalX = event.clientX - orbitStart.x;
			const totalY = event.clientY - orbitStart.y;
			if (!orbiting) {
				if (Math.abs(totalX) < 6 || Math.abs(totalX) <= Math.abs(totalY)) return;
				orbiting = true;
			}
			const dx = event.clientX - orbitLastX;
			orbitLastX = event.clientX;
			stopTransition();
			const spherical = cameraOffset();
			spherical.theta -= 2 * Math.PI * dx / canvas.clientHeight;
			spherical.makeSafe();
			camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(spherical));
			syncControls();
		}, { signal: events.signal });
		const endOrbit = (event: PointerEvent) => {
			if (event.pointerId === orbitPointer) orbitPointer = undefined;
		};
		canvas.addEventListener('pointerup', endOrbit, { signal: events.signal });
		canvas.addEventListener('pointercancel', endOrbit, { signal: events.signal });
		reducedMotion.addEventListener('change', () => { advanceCamera(performance.now()); requestRender(); }, { signal: events.signal });

		function resetView(animate = true) {
			const target = focusPosition();
			eclipticAxes.position.copy(target);
			eclipticAxes.scale.setScalar(view === 'moon' ? 1 / coordinateLength : view === 'earth' ? 3.2 / coordinateLength : 1);
			const distance = (view === 'moon' ? 2.4 : view === 'earth' ? 12 : 62) / Math.min(camera.aspect / 1.5, 1);
			animateCamera(new THREE.Spherical().setFromVector3(new THREE.Vector3(0.7, 0.65, 1).normalize().multiplyScalar(distance)), 450, animate, true);
		}

		function resize() {
			const width = host.clientWidth;
			const height = host.clientHeight;
			if (width <= 0 || height <= 0) return;
			const previousScale = Math.min(camera.aspect / 1.5, 1);
			camera.aspect = width / height;
			if (transition?.framing) transition.to.radius = THREE.MathUtils.clamp(transition.to.radius * previousScale / Math.min(camera.aspect / 1.5, 1), minDistance(), controls.maxDistance);
			camera.updateProjectionMatrix();
			renderer.setSize(width, height, false);
			requestRender();
		}
		observer = new ResizeObserver(resize);
		observer.observe(host);
		resize();
		resetView(false);

		return {
			update(date: Date, state: ReturnType<typeof solarState>) {
				const previous = focusPosition().clone();
				earthAxis.position.set(...state.earth);
				earth.rotation.y = state.earthRotation;
				moon.position.set(...state.moon);
				moon.lookAt(earthAxis.position);
				sunlight.position.copy(earthAxis.position).normalize().multiplyScalar(-50);
				if (view !== 'system') {
					const target = focusPosition();
					const movement = target.clone().sub(previous);
					camera.position.add(movement);
					controls.target.add(movement);
					eclipticAxes.position.copy(target);
					syncControls();
				}
				moonOrbit.position.copy(earthAxis.position);
				const day = date.toISOString().slice(0, 10);
				if (day !== orbitDay) {
					orbitDay = day;
					const sample = (days: number, position: (date: Date) => Point3) => Array.from({ length: 128 }, (_, index) => new THREE.Vector3(...position(new Date(date.getTime() + index / 128 * days * DAY_MS))));
					earthOrbit.geometry.dispose();
					earthOrbit.geometry = new THREE.BufferGeometry().setFromPoints(sample(365.256, earthPosition));
					moonOrbit.geometry.dispose();
					moonOrbit.geometry = new THREE.BufferGeometry().setFromPoints(sample(27.322, moonOffset));
				}
				if (date.getUTCFullYear() !== termsYear) placeTerms(date.getUTCFullYear());
				requestRender();
			},
			animating: () => transition !== undefined,
			render(timestamp: number) {
				advanceCamera(timestamp);
				if (host.clientWidth <= 0 || host.clientHeight <= 0) return;
				for (const { sprite, object, radius } of labels) {
					sprite.position.copy(object.getWorldPosition(new THREE.Vector3())).add(new THREE.Vector3(0, radius + 0.6, 0));
				}
				for (const { sprite, direction } of axisLabels) sprite.position.copy(eclipticAxes.localToWorld(direction.clone()));
				const focalLength = host.clientHeight / (2 * Math.tan(camera.fov * Math.PI / 360));
				// Non-attenuating sprites use screen-sized scales while retaining their world-space depth.
				for (const sprite of sprites) {
					const image = sprite.material.map!.image as HTMLCanvasElement;
					sprite.scale.set(image.width / 4 / focalLength, image.height / 4 / focalLength, 1);
				}
				renderer.render(scene, camera);
			},
			language(value: string) {
				if (labelLanguage === value) return;
				labelLanguage = value;
				for (const { sprite, names, color } of labels) {
					sprite.material.map!.dispose();
					sprite.material.map = labelTexture(names[value === 'zh' ? 1 : 0], color);
				}
				for (const { sprite, names } of termLabels) {
					sprite.material.map!.dispose();
					sprite.material.map = labelTexture(names[value === 'zh' ? 1 : 0], TERM_COLOR, false, TERM_FONT);
				}
				requestRender();
			},
			labels(visible: boolean) { bodyLabels.visible = visible; requestRender(); },
			terms(visible: boolean) { termMarks.visible = visible; requestRender(); },
			view(value: View, animate = true) { view = value; resetView(animate); },
			pick(clientX: number, clientY: number): View | undefined {
				const bounds = canvas.getBoundingClientRect();
				pointer.set((clientX - bounds.left) / bounds.width * 2 - 1, -(clientY - bounds.top) / bounds.height * 2 + 1);
				scene.updateMatrixWorld();
				camera.updateMatrixWorld();
				raycaster.setFromCamera(pointer, camera);
				const hit = raycaster.intersectObjects(bodies, false)[0];
				return hit ? bodyViews[bodies.findIndex((body) => body === hit.object)] : undefined;
			},
			reset: resetView,
			orbits(visible: boolean) { earthOrbit.visible = moonOrbit.visible = visible; requestRender(); },
			axis(visible: boolean) { rotationAxis.visible = visible; requestRender(); },
			equator(visible: boolean) { equator.visible = visible; requestRender(); },
			coordinates(visible: boolean) { eclipticAxes.visible = coordinateLabels.visible = visible; requestRender(); },
			key(key: string) {
				stopTransition();
				const spherical = cameraOffset();
				if (key === 'ArrowLeft') spherical.theta -= 0.1;
				if (key === 'ArrowRight') spherical.theta += 0.1;
				if (key === 'ArrowUp') spherical.phi -= 0.1;
				if (key === 'ArrowDown') spherical.phi += 0.1;
				if (key === '+' || key === '=') spherical.radius *= 0.9;
				if (key === '-' || key === '_') spherical.radius *= 1.1;
				spherical.makeSafe();
				spherical.radius = THREE.MathUtils.clamp(spherical.radius, controls.minDistance, controls.maxDistance);
				camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(spherical));
				syncControls();
			},
			dispose,
		};
	} catch (failure) {
		dispose();
		throw failure;
	}
}

const RATES = [1, 3600, 86400];
const RATE_LABELS = ['1×', '1h/s', '1d/s'];
const TIERS = [3600, 86400];

class SolarObservatory extends HTMLElement {
	private cleanup?: () => void;

	connectedCallback() {
		const events = new AbortController();
		const signal = events.signal;
		const dateInput = this.querySelector<HTMLInputElement>('#solar-time')!;
		const rewindButton = this.querySelector<HTMLButtonElement>('[data-rewind]')!;
		const forwardButton = this.querySelector<HTMLButtonElement>('[data-forward]')!;
		const rewindIcon = rewindButton.querySelector<HTMLElement>('[data-icon]')!;
		const rewindTier = rewindButton.querySelector<HTMLElement>('[data-tier]')!;
		const forwardIcon = forwardButton.querySelector<HTMLElement>('[data-icon]')!;
		const forwardTier = forwardButton.querySelector<HTMLElement>('[data-tier]')!;
		const nowButton = this.querySelector<HTMLButtonElement>('[data-now]')!;
		const rateReadout = this.querySelector<HTMLOutputElement>('[data-rate]')!;
		const error = this.querySelector<HTMLElement>('#time-error')!;
		const pauseButton = this.querySelector<HTMLButtonElement>('[data-pause]')!;
		const status = this.querySelector<HTMLElement>('.status')!;
		const viewport = this.querySelector<HTMLElement>('.viewport')!;
		const fullscreenButton = this.querySelector<HTMLButtonElement>('[data-fullscreen]');
		const fullscreenTime = this.querySelector<HTMLTimeElement>('[data-fullscreen-time]')!;
		const fullscreenError = this.querySelector<HTMLElement>('[data-fullscreen-error]')!;
		const restoring = this.querySelector<HTMLElement>('[data-restoring]')!;
		restoring.hidden = true;
		if (!document.fullscreenEnabled) fullscreenButton?.remove();
		const labelsInput = this.querySelector<HTMLInputElement>('[data-labels]')!;
		const termsInput = this.querySelector<HTMLInputElement>('[data-terms]')!;
		let view = this.querySelector<HTMLElement>('[data-view][aria-pressed="true"]')!.dataset.view as View;
		const labelVisibility = { system: false, earth: false, moon: false };
		labelVisibility[view] = labelsInput.checked;
		let time = parseTime(dateInput.value) ?? Date.now();
		let anchor = performance.now();
		let anchorTime = time;
		let speed = Number(rateReadout.dataset.speed);
		let paused = pauseButton.getAttribute('aria-pressed') === 'true';
		let live = status.dataset.mode === 'live';
		let contextLost = false;
		let frame = 0;
		let lastFrame = 0;
		const frameInterval = 1000 / 30;
		let scene: ReturnType<typeof makeScene> | undefined;
		let state = solarState(new Date(time));
		const language = () => document.documentElement.dataset.siteLang === 'zh' ? 'zh' : 'en';

		const renderFrame = (timestamp: number) => {
			if (document.hidden || contextLost) { frame = 0; return; }
			const continuous = (!paused && Math.abs(speed) > 1) || scene?.animating();
			if (continuous) {
				const elapsed = timestamp - lastFrame;
				if (elapsed < frameInterval) {
					frame = requestAnimationFrame(renderFrame);
					return;
				}
				lastFrame = timestamp - elapsed % frameInterval;
				if (!paused && Math.abs(speed) > 1) tick(false);
			}
			scene?.render(timestamp);
			frame = 0;
			if ((!paused && Math.abs(speed) > 1) || scene?.animating()) requestRender();
		};
		const requestRender = () => {
			if (!frame && scene && !document.hidden && !contextLost) frame = requestAnimationFrame(renderFrame);
		};
		try {
			scene = makeScene(this.querySelector<HTMLElement>('.canvas-host')!, requestRender);
			scene.labels(labelsInput.checked);
			scene.orbits(this.querySelector<HTMLInputElement>('[data-orbits]')!.checked);
			scene.axis(this.querySelector<HTMLInputElement>('[data-axis]')!.checked);
			scene.equator(this.querySelector<HTMLInputElement>('[data-equator]')!.checked);
			scene.coordinates(this.querySelector<HTMLInputElement>('[data-coordinates]')!.checked);
			scene.terms(termsInput.checked);
			scene.view(view, false);
			this.querySelector<HTMLElement>('[data-unavailable]')!.hidden = true;
			this.querySelector<HTMLCanvasElement>('canvas')!.hidden = false;
			this.querySelectorAll<HTMLButtonElement>('[data-view], [data-reset]').forEach((button) => { button.disabled = false; });
			this.querySelectorAll<HTMLInputElement>('[data-orbits], [data-labels], [data-axis], [data-equator], [data-coordinates], [data-terms]').forEach((input) => { input.disabled = false; });
			this.dataset.rendering = 'ready';
		} catch (failure) {
			scene?.dispose();
			scene = undefined;
			cancelAnimationFrame(frame);
			frame = 0;
			console.warn('Orbital observatory: WebGL unavailable.', failure);
			this.querySelector<HTMLElement>('[data-unavailable]')!.hidden = false;
			this.querySelector<HTMLCanvasElement>('canvas')!.hidden = true;
			this.querySelectorAll<HTMLButtonElement>('[data-view], [data-reset]').forEach((button) => { button.disabled = true; });
			this.querySelectorAll<HTMLInputElement>('[data-orbits], [data-labels], [data-axis], [data-equator], [data-coordinates], [data-terms]').forEach((input) => { input.disabled = true; });
			this.dataset.rendering = 'unavailable';
		}
		this.querySelector<HTMLElement>('[data-loading]')!.hidden = true;

		const updateReadouts = () => {
			const lang = language();
			this.querySelector<HTMLElement>('[data-sun-distance]')!.textContent = state.sunDistanceAU.toFixed(4);
			this.querySelector<HTMLElement>('[data-moon-distance]')!.textContent = Math.round(state.moonDistanceKM).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US');
			this.querySelector<HTMLElement>('[data-phase]')!.textContent = phases[lang][moonPhaseIndex(state.phase)];
			this.querySelector<HTMLElement>('[data-illumination]')!.textContent = `${(state.illuminated * 100).toFixed(1)}%`;
		};
		const updateLanguage = () => {
			const lang = language();
			scene?.language(lang);
			const rewindName = lang === 'zh' ? '快速倒退' : 'Quick reverse';
			rewindButton.setAttribute('aria-label', rewindName);
			rewindButton.title = rewindName;
			const forwardName = lang === 'zh' ? '快速前进' : 'Quick forward';
			forwardButton.setAttribute('aria-label', forwardName);
			forwardButton.title = forwardName;
			const nowName = lang === 'zh' ? '回到此刻' : 'Back to now';
			nowButton.setAttribute('aria-label', nowName);
			nowButton.title = nowName;
			rateReadout.setAttribute('aria-label', lang === 'zh' ? '播放速度' : 'Playback speed');
			this.querySelector('canvas')!.setAttribute('aria-label', lang === 'zh' ? '可交互的太阳、地球与月球 3D 视图' : 'Interactive 3D Sun, Earth and Moon');
			this.querySelector('.viewport')!.setAttribute('aria-label', lang === 'zh' ? '轨道天文台' : 'Orbital observatory');
			this.querySelector('.time-panel')!.setAttribute('aria-label', lang === 'zh' ? '时间控制' : 'Time controls');
			this.querySelector('.legend-panel')!.setAttribute('aria-label', lang === 'zh' ? '图例与说明' : 'Layers & guides');
			this.querySelector('.view-buttons')!.setAttribute('aria-label', lang === 'zh' ? '相机视角' : 'Camera view');
			fullscreenTime.setAttribute('aria-label', lang === 'zh' ? '模拟时间（UTC）' : 'Simulation time (UTC)');
			updateControls();
		};
		const updateControls = () => {
			const isoTime = new Date(time).toISOString();
			fullscreenTime.dateTime = isoTime;
			fullscreenTime.textContent = `${isoTime.slice(0, 19).replace('T', ' ')} UTC`;
			if (document.activeElement !== dateInput && error.hidden) dateInput.value = isoTime.slice(0, 19);
			const mode = paused ? 'paused' : live ? 'live' : 'simulation';
			status.dataset.mode = mode;
			this.querySelectorAll<HTMLElement>('[data-status]').forEach((element) => { element.hidden = element.dataset.status !== mode; });
			pauseButton.setAttribute('aria-pressed', String(paused));
			const accelerated = Math.abs(speed) > 1;
			const pauseName = language() === 'zh'
				? (accelerated ? '播放' : paused ? '继续' : '暂停')
				: (accelerated ? 'Play' : paused ? 'Resume' : 'Pause');
			pauseButton.setAttribute('aria-label', pauseName);
			pauseButton.title = pauseName;
			const playIcon = paused || accelerated;
			this.querySelectorAll<HTMLElement>('[data-pause-label]').forEach((element) => { element.hidden = playIcon; });
			this.querySelectorAll<HTMLElement>('[data-resume-label]').forEach((element) => { element.hidden = !playIcon; });
			const engaged = !paused && accelerated;
			const reverseEngaged = engaged && speed < 0;
			const forwardEngaged = engaged && speed > 0;
			rewindButton.setAttribute('aria-pressed', String(reverseEngaged));
			forwardButton.setAttribute('aria-pressed', String(forwardEngaged));
			const tierLabel = RATE_LABELS[RATES.indexOf(Math.abs(speed))];
			rewindIcon.hidden = reverseEngaged;
			rewindTier.hidden = !reverseEngaged;
			if (reverseEngaged && rewindTier.textContent !== tierLabel) rewindTier.textContent = tierLabel;
			forwardIcon.hidden = forwardEngaged;
			forwardTier.hidden = !forwardEngaged;
			if (forwardEngaged && forwardTier.textContent !== tierLabel) forwardTier.textContent = tierLabel;
			rateReadout.dataset.speed = String(speed);
			const rateLabel = (speed < 0 ? '−' : '') + RATE_LABELS[RATES.indexOf(Math.abs(speed))];
			if (rateReadout.textContent !== rateLabel) rateReadout.textContent = rateLabel;
			updateReadouts();
		};
		const update = (refreshControls = true) => {
			state = solarState(new Date(time));
			if (refreshControls) updateControls();
			scene?.update(new Date(time), state);
		};
		const reanchor = () => { anchorTime = time; anchor = performance.now(); };
		const tick = (refreshControls = true) => {
			if (paused || document.hidden) return;
			time = live ? Date.now() : anchorTime + (performance.now() - anchor) * speed;
			if (time >= MAX_TIME) { time = MAX_TIME; paused = true; live = false; refreshControls = true; }
			else if (time <= MIN_TIME) { time = MIN_TIME; paused = true; live = false; refreshControls = true; }
			update(refreshControls);
		};
		const clearError = () => {
			error.hidden = true;
			dateInput.removeAttribute('aria-invalid');
			dateInput.removeAttribute('aria-describedby');
		};
		dateInput.addEventListener('change', () => {
			const parsed = parseTime(dateInput.value);
			if (parsed === null || !dateInput.validity.valid) {
				error.hidden = false;
				dateInput.setAttribute('aria-invalid', 'true');
				dateInput.setAttribute('aria-describedby', 'time-error');
				return;
			}
			clearError();
			time = parsed;
			paused = true;
			live = false;
			reanchor();
			update();
		}, { signal });
		const togglePause = () => {
			tick();
			if (Math.abs(speed) > 1) { speed = 1; paused = false; }
			else paused = !paused;
			live = false;
			reanchor();
			update();
		};
		pauseButton.addEventListener('click', togglePause, { signal });
		nowButton.addEventListener('click', () => {
			clearError();
			time = Date.now();
			paused = false;
			live = true;
			speed = 1;
			reanchor();
			update();
		}, { signal });
		// Tapping the engaged direction steps up a tier and holds at the top tier.
		const setTransport = (direction: -1 | 1) => {
			clearError();
			tick();
			live = false;
			const index = TIERS.indexOf(Math.abs(speed));
			const engaged = index >= 0 && Math.sign(speed) === direction;
			if (engaged && !paused) speed = direction * TIERS[Math.min(index + 1, TIERS.length - 1)];
			else if (!engaged) speed = direction * TIERS[0];
			paused = false;
			reanchor();
			update();
		};
		rewindButton.addEventListener('click', () => setTransport(-1), { signal });
		forwardButton.addEventListener('click', () => setTransport(1), { signal });
		const setView = (value: View) => {
			view = value;
			labelsInput.checked = labelVisibility[view];
			scene?.labels(labelsInput.checked);
			this.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.view === view)));
			this.querySelectorAll<HTMLElement>('[data-coordinate-origin]').forEach((element) => { element.hidden = element.dataset.coordinateOrigin !== view; });
			scene?.view(view);
		};
		this.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view as View), { signal }));
		this.querySelector('[data-reset]')!.addEventListener('click', () => scene?.reset(), { signal });
		fullscreenButton?.addEventListener('click', async () => {
			fullscreenError.hidden = true;
			try {
				if (document.fullscreenElement === viewport) await document.exitFullscreen();
				else await viewport.requestFullscreen();
			} catch {
				fullscreenError.hidden = false;
			}
		}, { signal });
		const updateFullscreen = () => {
			const active = document.fullscreenElement === viewport;
			if (fullscreenButton?.isConnected) {
				fullscreenButton.setAttribute('aria-pressed', String(active));
				this.querySelector<HTMLElement>('[data-enter-fullscreen]')!.hidden = active;
				this.querySelector<HTMLElement>('[data-exit-fullscreen]')!.hidden = !active;
			}
			fullscreenTime.hidden = !active;
			if (active) this.querySelector('canvas')!.focus({ preventScroll: true });
			fullscreenError.hidden = true;
			updateControls();
			requestRender();
		};
		document.addEventListener('fullscreenchange', updateFullscreen, { signal });
		updateFullscreen();
		this.querySelector<HTMLInputElement>('[data-orbits]')!.addEventListener('change', (event) => scene?.orbits((event.target as HTMLInputElement).checked), { signal });
		this.querySelector<HTMLInputElement>('[data-axis]')!.addEventListener('change', (event) => scene?.axis((event.target as HTMLInputElement).checked), { signal });
		this.querySelector<HTMLInputElement>('[data-equator]')!.addEventListener('change', (event) => scene?.equator((event.target as HTMLInputElement).checked), { signal });
		this.querySelector<HTMLInputElement>('[data-coordinates]')!.addEventListener('change', (event) => scene?.coordinates((event.target as HTMLInputElement).checked), { signal });
		termsInput.addEventListener('change', () => scene?.terms(termsInput.checked), { signal });
		labelsInput.addEventListener('change', () => {
			labelVisibility[view] = labelsInput.checked;
			scene?.labels(labelsInput.checked);
		}, { signal });
		this.querySelector('canvas')!.addEventListener('keydown', (event) => {
			if (event.ctrlKey || event.metaKey || event.altKey) return;
			if (event.key === ' ') {
				event.preventDefault();
				if (!event.repeat) togglePause();
			} else if (event.key === 'Escape' && document.fullscreenElement === viewport) {
				event.preventDefault();
				void document.exitFullscreen();
			} else if (event.key === 'Home') {
				event.preventDefault();
				scene?.reset();
			} else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '-', '=', '_'].includes(event.key)) {
				event.preventDefault();
				scene?.key(event.key);
			}
		}, { signal });
		if (scene) {
			const canvas = this.querySelector('canvas')!;
			const pointers = new Map<number, { x: number; y: number; moved: boolean }>();
			canvas.addEventListener('pointerdown', (event) => {
				if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || contextLost) return;
				pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, moved: false });
				if (pointers.size > 1) for (const pointer of pointers.values()) pointer.moved = true;
			}, { signal });
			canvas.addEventListener('pointermove', (event) => {
				const pointer = pointers.get(event.pointerId);
				if (pointer && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 5) pointer.moved = true;
				if (!pointers.size && !contextLost) canvas.style.cursor = scene?.pick(event.clientX, event.clientY) ? 'pointer' : '';
			}, { signal });
			canvas.addEventListener('pointerup', (event) => {
				const pointer = pointers.get(event.pointerId);
				pointers.delete(event.pointerId);
				if (!pointer || pointer.moved || contextLost || Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 5) return;
				const selected = scene?.pick(event.clientX, event.clientY);
				if (selected) setView(selected);
				canvas.style.cursor = selected ? 'pointer' : '';
			}, { signal });
			canvas.addEventListener('pointercancel', (event) => { pointers.delete(event.pointerId); }, { signal });
			canvas.addEventListener('pointerleave', () => { canvas.style.cursor = ''; }, { signal });
			canvas.addEventListener('webglcontextlost', (event) => {
				event.preventDefault();
				contextLost = true;
				pointers.clear();
				canvas.style.cursor = '';
				cancelAnimationFrame(frame);
				frame = 0;
				restoring.hidden = false;
				this.dataset.rendering = 'restoring';
			}, { signal });
			canvas.addEventListener('webglcontextrestored', () => {
				contextLost = false;
				restoring.hidden = true;
				this.dataset.rendering = 'ready';
				tick();
				requestRender();
			}, { signal });
		}
		const languageObserver = new MutationObserver(updateLanguage);
		languageObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-site-lang'] });
		const timer = window.setInterval(() => {
			if (paused || document.hidden) return;
			if (scene && Math.abs(speed) > 1) updateControls();
			else tick();
		}, 1000);
		document.addEventListener('visibilitychange', () => {
			if (document.hidden) {
				cancelAnimationFrame(frame);
				frame = 0;
			} else {
				tick();
				requestRender();
			}
		}, { signal });
		updateLanguage();
		update();
		this.cleanup = () => {
			events.abort();
			clearInterval(timer);
			cancelAnimationFrame(frame);
			languageObserver.disconnect();
			scene?.dispose();
		};
	}

	disconnectedCallback() {
		this.cleanup?.();
		this.cleanup = undefined;
	}
}

customElements.define('solar-observatory', SolarObservatory);
