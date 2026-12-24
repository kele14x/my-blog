import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
	DAY_MS, MIN_TIME, MAX_TIME, earthPosition, moonOffset,
	moonPhaseIndex, parseTime, solarState, type Point3,
} from './solar-system';

const phases = {
	en: ['New Moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full Moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'],
	zh: ['新月', '娥眉月', '上弦月', '盈凸月', '满月', '亏凸月', '下弦月', '残月'],
};

function surfaceTexture(body: 'sun' | 'earth' | 'moon') {
	const canvas = document.createElement('canvas');
	canvas.width = 1024;
	canvas.height = 512;
	const context = canvas.getContext('2d')!;
	context.fillStyle = { sun: '#ffc46a', earth: '#397eae', moon: '#c6c0b7' }[body];
	context.fillRect(0, 0, 1024, 512);
	if (body === 'earth') {
		const continents = [
			[[-168, 65], [-140, 72], [-110, 70], [-80, 55], [-55, 50], [-80, 25], [-97, 15], [-110, 25], [-125, 45]],
			[[-80, 10], [-65, 10], [-40, -5], [-35, -15], [-55, -35], [-70, -55], [-75, -25]],
			[[-17, 35], [10, 37], [40, 15], [50, 10], [35, -25], [20, -35], [10, -30], [-5, 5]],
			[[-10, 36], [-10, 58], [20, 72], [50, 65], [80, 75], [140, 70], [178, 60], [145, 45], [130, 30], [110, 0], [95, 10], [80, 8], [65, 25], [40, 30], [30, 40]],
			[[112, -12], [135, -10], [153, -25], [145, -39], [115, -34]],
			[[-55, 60], [-25, 72], [-40, 83], [-60, 80]],
		];
		context.fillStyle = '#91ae7d';
		for (const continent of continents) {
			context.beginPath();
			continent.forEach(([longitude, latitude], index) => {
				const x = (longitude + 180) / 360 * 1024;
				const y = (90 - latitude) / 180 * 512;
				if (index === 0) context.moveTo(x, y);
				else context.lineTo(x, y);
			});
			context.closePath();
			context.fill();
		}
		context.fillStyle = '#e0ebdf';
		context.fillRect(0, 480, 1024, 32);
		context.fillRect(0, 0, 1024, 16);
	} else {
		for (let index = 0; index < 220; index++) {
			const x = ((index * 137.508) % 1024);
			const y = ((index * 79.31) % 512);
			const radius = body === 'moon' ? 3 + index % 18 : 2 + index % 9;
			context.fillStyle = body === 'moon' ? '#8d898144' : '#e98c3044';
			context.beginPath();
			context.ellipse(x, y, radius, radius * 0.7, 0, 0, Math.PI * 2);
			context.fill();
		}
	}
	const texture = new THREE.CanvasTexture(canvas);
	texture.colorSpace = THREE.SRGBColorSpace;
	return texture;
}

function labelTexture(text: string, color: string, dashed = false) {
	const canvas = document.createElement('canvas');
	const context = canvas.getContext('2d')!;
	context.font = '13px monospace';
	const width = Math.ceil(context.measureText(text).width) + 18;
	const height = 24;
	canvas.width = width * 4;
	canvas.height = height * 4;
	context.scale(4, 4);
	context.font = '13px monospace';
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
	renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
	const scene = new THREE.Scene();
	const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 1500);
	const controls = new OrbitControls(camera, canvas);
	controls.enablePan = false;
	controls.minDistance = 5;
	controls.maxDistance = 180;
	controls.addEventListener('change', requestRender);

	const sun = new THREE.Mesh(new THREE.SphereGeometry(2.7, 48, 32), new THREE.MeshBasicMaterial({ map: surfaceTexture('sun') }));
	const earth = new THREE.Mesh(new THREE.SphereGeometry(0.9, 48, 32), new THREE.MeshStandardMaterial({ map: surfaceTexture('earth'), roughness: 0.9 }));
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
	const moon = new THREE.Mesh(new THREE.SphereGeometry(0.28, 32, 24), new THREE.MeshStandardMaterial({ map: surfaceTexture('moon'), roughness: 1 }));
	const sunlight = new THREE.DirectionalLight('#fff3d8', 3);
	scene.add(sun, earthAxis, moon, sunlight, new THREE.AmbientLight('#a5b1d5', 0.35));

	const starPoints: number[] = [];
	for (let index = 0; index < 850; index++) {
		const theta = index * 2.399963;
		const y = 1 - 2 * (index + 0.5) / 850;
		const radius = Math.sqrt(1 - y * y);
		starPoints.push(300 * radius * Math.cos(theta), 300 * y, 300 * radius * Math.sin(theta));
	}
	const starGeometry = new THREE.BufferGeometry();
	starGeometry.setAttribute('position', new THREE.Float32BufferAttribute(starPoints, 3));
	scene.add(new THREE.Points(starGeometry, new THREE.PointsMaterial({ color: '#d1c2db', size: 0.55, transparent: true, opacity: 0.75 })));

	const earthOrbit = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#b68b58', transparent: true, opacity: 0.65 }));
	const moonOrbit = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#708fac', transparent: true, opacity: 0.7 }));
	scene.add(earthOrbit, moonOrbit);
	const eclipticAxes = new THREE.Group();
	const coordinateLength = 16;
	const coordinateLabels = new THREE.Group();
	const bodyLabels = new THREE.Group();
	const makeLabel = (text: string, color: string, dashed = false) => {
		const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
			map: labelTexture(text, color, dashed),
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
	const sprites = [...labels, ...axisLabels].map(({ sprite }) => sprite);
	let view = 'system';
	let orbitDay = '';
	let labelLanguage = 'en';

	function resetView() {
		const target = view === 'earth' ? earthAxis.position : new THREE.Vector3();
		eclipticAxes.position.copy(target);
		eclipticAxes.scale.setScalar(view === 'earth' ? 3.2 / coordinateLength : 1);
		controls.target.copy(target);
		const distance = (view === 'earth' ? 12 : 62) / Math.min(camera.aspect / 1.5, 1);
		camera.position.copy(target).add(new THREE.Vector3(0.7, 0.65, 1).normalize().multiplyScalar(distance));
		controls.update();
		requestRender();
	}

	function resize() {
		const width = host.clientWidth;
		const height = host.clientHeight;
		camera.aspect = width / height;
		camera.updateProjectionMatrix();
		renderer.setSize(width, height, false);
		resetView();
	}
	const observer = new ResizeObserver(resize);
	observer.observe(host);
	resize();

	return {
		update(date: Date, state: ReturnType<typeof solarState>) {
			const previous = earthAxis.position.clone();
			earthAxis.position.set(...state.earth);
			earth.rotation.y = state.earthRotation;
			moon.position.set(...state.moon);
			moon.lookAt(earthAxis.position);
			sunlight.position.copy(earthAxis.position).normalize().multiplyScalar(-50);
			if (view === 'earth') {
				camera.position.add(earthAxis.position.clone().sub(previous));
				controls.target.copy(earthAxis.position);
				eclipticAxes.position.copy(earthAxis.position);
				controls.update();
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
			requestRender();
		},
		render() {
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
			requestRender();
		},
		labels(visible: boolean) { bodyLabels.visible = visible; requestRender(); },
		view(value: string) { view = value; resetView(); },
		reset: resetView,
		orbits(visible: boolean) { earthOrbit.visible = moonOrbit.visible = visible; requestRender(); },
		axis(visible: boolean) { rotationAxis.visible = visible; requestRender(); },
		equator(visible: boolean) { equator.visible = visible; requestRender(); },
		coordinates(visible: boolean) { eclipticAxes.visible = coordinateLabels.visible = visible; requestRender(); },
		key(key: string) {
			const offset = camera.position.clone().sub(controls.target);
			const spherical = new THREE.Spherical().setFromVector3(offset);
			if (key === 'ArrowLeft') spherical.theta -= 0.1;
			if (key === 'ArrowRight') spherical.theta += 0.1;
			if (key === 'ArrowUp') spherical.phi -= 0.1;
			if (key === 'ArrowDown') spherical.phi += 0.1;
			if (key === '+' || key === '=') spherical.radius *= 0.9;
			if (key === '-' || key === '_') spherical.radius *= 1.1;
			spherical.makeSafe();
			spherical.radius = THREE.MathUtils.clamp(spherical.radius, controls.minDistance, controls.maxDistance);
			camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(spherical));
			controls.update();
		},
		dispose() {
			observer.disconnect();
			controls.dispose();
			scene.traverse((object) => {
				if (object instanceof THREE.Mesh || object instanceof THREE.Sprite || object instanceof THREE.Line || object instanceof THREE.Points) {
					object.geometry.dispose();
					const materials = Array.isArray(object.material) ? object.material : [object.material];
					for (const material of materials) {
						if ('map' in material && material.map instanceof THREE.Texture) material.map.dispose();
						material.dispose();
					}
				}
			});
			renderer.dispose();
		},
	};
}

class SolarObservatory extends HTMLElement {
	private cleanup?: () => void;

	connectedCallback() {
		const events = new AbortController();
		const signal = events.signal;
		const dateInput = this.querySelector<HTMLInputElement>('#solar-time')!;
		const speedInput = this.querySelector<HTMLSelectElement>('#solar-speed')!;
		const error = this.querySelector<HTMLElement>('#time-error')!;
		const pauseButton = this.querySelector<HTMLButtonElement>('[data-pause]')!;
		const status = this.querySelector<HTMLElement>('.status')!;
		const labelsInput = this.querySelector<HTMLInputElement>('[data-labels]')!;
		const labelVisibility = { system: labelsInput.checked, earth: false };
		let view: 'system' | 'earth' = 'system';
		let time = Date.now();
		let anchor = performance.now();
		let anchorTime = time;
		let speed = 1;
		let paused = false;
		let live = true;
		let frame = 0;
		let lastFrame = 0;
		const frameInterval = 1000 / 30;
		let scene: ReturnType<typeof makeScene> | undefined;
		let state = solarState(new Date(time));
		const language = () => document.documentElement.dataset.siteLang === 'zh' ? 'zh' : 'en';

		const renderFrame = (timestamp: number) => {
			if (document.hidden) { frame = 0; return; }
			if (!paused && speed > 1) {
				const elapsed = timestamp - lastFrame;
				if (elapsed < frameInterval) {
					frame = requestAnimationFrame(renderFrame);
					return;
				}
				lastFrame = timestamp - elapsed % frameInterval;
				tick(false);
			}
			scene?.render();
			frame = 0;
			if (!paused && speed > 1) requestRender();
		};
		const requestRender = () => {
			if (!frame && scene && !document.hidden) frame = requestAnimationFrame(renderFrame);
		};
		try {
			scene = makeScene(this.querySelector<HTMLElement>('.canvas-host')!, requestRender);
			scene.labels(labelsInput.checked);
			this.dataset.rendering = 'ready';
		} catch (failure) {
			console.warn('Orbital observatory: WebGL unavailable.', failure);
			this.querySelector<HTMLElement>('[data-unavailable]')!.hidden = false;
			this.querySelector<HTMLCanvasElement>('canvas')!.hidden = true;
			this.querySelectorAll<HTMLButtonElement>('[data-view], [data-reset]').forEach((button) => { button.disabled = true; });
			this.querySelectorAll<HTMLInputElement>('[data-orbits], [data-labels], [data-axis], [data-equator], [data-coordinates]').forEach((input) => { input.disabled = true; });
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
			for (const option of speedInput.options) option.textContent = option.dataset[lang]!;
			this.querySelector('canvas')!.setAttribute('aria-label', lang === 'zh' ? '可交互的太阳、地球与月球 3D 视图' : 'Interactive 3D Sun, Earth and Moon');
			this.querySelector('.viewport')!.setAttribute('aria-label', lang === 'zh' ? '轨道天文台' : 'Orbital observatory');
			this.querySelector('.time-panel')!.setAttribute('aria-label', lang === 'zh' ? '时间控制' : 'Time controls');
			this.querySelector('.legend-panel')!.setAttribute('aria-label', lang === 'zh' ? '图例与说明' : 'Layers & guides');
			this.querySelector('.view-buttons')!.setAttribute('aria-label', lang === 'zh' ? '相机视角' : 'Camera view');
			updateReadouts();
		};
		const updateControls = () => {
			if (document.activeElement !== dateInput && error.hidden) dateInput.value = new Date(time).toISOString().slice(0, 19);
			const mode = paused ? 'paused' : live ? 'live' : 'simulation';
			status.dataset.mode = mode;
			this.querySelectorAll<HTMLElement>('[data-status]').forEach((element) => { element.hidden = element.dataset.status !== mode; });
			pauseButton.setAttribute('aria-pressed', String(paused));
			this.querySelector<HTMLElement>('[data-pause-label]')!.hidden = paused;
			this.querySelector<HTMLElement>('[data-resume-label]')!.hidden = !paused;
			this.querySelectorAll<HTMLButtonElement>('[data-step]').forEach((button) => {
				const next = time + Number(button.dataset.step) * DAY_MS;
				button.disabled = next < MIN_TIME || next > MAX_TIME;
			});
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
		pauseButton.addEventListener('click', () => {
			tick();
			paused = !paused;
			live = false;
			reanchor();
			update();
		}, { signal });
		this.querySelector('[data-now]')!.addEventListener('click', () => {
			clearError();
			time = Date.now();
			paused = false;
			live = true;
			speed = 1;
			speedInput.value = '1';
			reanchor();
			update();
		}, { signal });
		this.querySelectorAll<HTMLButtonElement>('[data-step]').forEach((button) => button.addEventListener('click', () => {
			clearError();
			time = THREE.MathUtils.clamp(time + Number(button.dataset.step) * DAY_MS, MIN_TIME, MAX_TIME);
			paused = true;
			live = false;
			reanchor();
			update();
		}, { signal }));
		speedInput.addEventListener('change', () => {
			tick();
			speed = Number(speedInput.value);
			live = false;
			reanchor();
			update();
		}, { signal });
		this.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((button) => button.addEventListener('click', () => {
			view = button.dataset.view as 'system' | 'earth';
			labelsInput.checked = labelVisibility[view];
			scene?.labels(labelsInput.checked);
			this.querySelectorAll('[data-view]').forEach((other) => other.setAttribute('aria-pressed', String(other === button)));
			this.querySelectorAll<HTMLElement>('[data-coordinate-origin]').forEach((element) => { element.hidden = element.dataset.coordinateOrigin !== view; });
			scene?.view(view);
		}, { signal }));
		this.querySelector('[data-reset]')!.addEventListener('click', () => scene?.reset(), { signal });
		this.querySelector<HTMLInputElement>('[data-orbits]')!.addEventListener('change', (event) => scene?.orbits((event.target as HTMLInputElement).checked), { signal });
		this.querySelector<HTMLInputElement>('[data-axis]')!.addEventListener('change', (event) => scene?.axis((event.target as HTMLInputElement).checked), { signal });
		this.querySelector<HTMLInputElement>('[data-equator]')!.addEventListener('change', (event) => scene?.equator((event.target as HTMLInputElement).checked), { signal });
		this.querySelector<HTMLInputElement>('[data-coordinates]')!.addEventListener('change', (event) => scene?.coordinates((event.target as HTMLInputElement).checked), { signal });
		labelsInput.addEventListener('change', () => {
			labelVisibility[view] = labelsInput.checked;
			scene?.labels(labelsInput.checked);
		}, { signal });
		this.querySelector('canvas')!.addEventListener('keydown', (event) => {
			if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '-', '=', '_'].includes(event.key)) {
				event.preventDefault();
				scene?.key(event.key);
			}
		}, { signal });
		const languageObserver = new MutationObserver(updateLanguage);
		languageObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-site-lang'] });
		const timer = window.setInterval(() => {
			if (paused || document.hidden) return;
			if (scene && speed > 1) updateControls();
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

	disconnectedCallback() { this.cleanup?.(); }
}

customElements.define('solar-observatory', SolarObservatory);
