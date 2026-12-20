import * as T from "three";

/** Stable spatial grain, never used to place graph nodes or infer relationships. */
export function grain(x: number, z: number, seed = 0): number {
  let n = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ seed;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}
export function field(x: number, z: number, period = 256): number {
  const ix = Math.floor(x),
    iz = Math.floor(z);
  const sx = x - ix,
    sz = z - iz;
  const u = sx * sx * (3 - 2 * sx),
    v = sz * sz * (3 - 2 * sz);
  const sample = (a: number, b: number) =>
    grain(
      ((a % period) + period) % period,
      ((b % period) + period) % period,
      1949,
    );
  return T.MathUtils.lerp(
    T.MathUtils.lerp(sample(ix, iz), sample(ix + 1, iz), u),
    T.MathUtils.lerp(sample(ix, iz + 1), sample(ix + 1, iz + 1), u),
    v,
  );
}

export type Surface =
  "stone" | "paving" | "roof" | "asphalt" | "grass" | "water";
/** Small CPU-generated, repeatable material assets; no DOM, network or random seed. */
export function surfaceTexture(surface: Surface): T.DataTexture {
  const size = 256,
    pixels = new Uint8Array(size * size * 4);
  const base: Record<Surface, [number, number, number]> = {
    stone: [226, 232, 240],
    paving: [203, 213, 225],
    roof: [203, 213, 225],
    asphalt: [148, 163, 184],
    grass: [218, 226, 234],
    water: [186, 206, 224],
  };
  for (let z = 0; z < size; z++)
    for (let x = 0; x < size; x++) {
      const g = grain(x, z, 7931),
        broad = field(x / 32, z / 32, 8);
      let light = (g - 0.5) * 16 + (broad - 0.5) * 14;
      if (surface === "paving") {
        const row = Math.floor(z / 32),
          sx = (x + (row % 2) * 32) % 64;
        if (sx < 2 || z % 32 < 2) light -= 27;
        if (sx === 2 || z % 32 === 2) light += 9;
      }
      if (
        surface === "stone" &&
        (z % 32 === 0 || (x + (Math.floor(z / 32) % 2) * 16) % 64 === 0)
      )
        light -= 8;
      if (surface === "roof" && x % 32 < 2) light -= 18;
      if (surface === "grass")
        light +=
          (field(x / 64, z / 64, 4) - 0.5) * 14 +
          (field(x / 8, z / 8, 32) - 0.5) * 14;
      if (surface === "water")
        light =
          (broad - 0.5) * 8 +
          Math.pow(
            Math.max(
              0,
              Math.sin(
                (z / 256) * Math.PI * 32 + Math.sin((x / 256) * Math.PI * 4),
              ),
            ),
            14,
          ) *
            9;
      const i = (z * size + x) * 4;
      for (let c = 0; c < 3; c++)
        pixels[i + c] = Math.max(0, Math.min(255, base[surface][c]! + light));
      pixels[i + 3] = 255;
    }
  const texture = new T.DataTexture(pixels, size, size, T.RGBAFormat);
  texture.name = `procedural-${surface}`;
  texture.colorSpace = T.SRGBColorSpace;
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  texture.magFilter = T.LinearFilter;
  texture.minFilter = T.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/** World-size paving tiles instead of stretching a texture over each district. */
export function planarUV(
  geometry: T.BufferGeometry,
  scale: number,
  plane: "xy" | "xz" = "xz",
) {
  const p = geometry.getAttribute("position"),
    uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = p.getX(i) / scale;
    uv[i * 2 + 1] = (plane === "xz" ? p.getZ(i) : p.getY(i)) / scale;
  }
  geometry.setAttribute("uv", new T.BufferAttribute(uv, 2));
}
