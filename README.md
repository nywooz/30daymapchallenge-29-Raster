# Global Wind & Ocean Particle Flow · #30DayMapChallenge Day 29 (Raster)

An interactive HTML5 Canvas & TypeScript geospatial visualization for **#30DayMapChallenge Day 29 ("Raster — Do something cool with pixels")**. Models a global `360 × 180` (`1° × 1°`) equirectangular velocity raster storing zonal (`U`), meridional (`V`), and derived speed fields, animating thousands of particles at 60 fps using bilinear interpolation and offscreen trail compositing.

---

## Key Features

- **Calm Initialization Convergence**: Launches with a photosensitivity-safe density (~900 soft-opacity pixels ramping gently to 4,000 particles) where scattered pixels sweep inward into an aligned equirectangular lattice before seamlessly transitioning into wind/ocean streamlines (respects `prefers-reduced-motion`).
- **Built-in Geophysical Flow Presets**:
  - **Atmospheric Wind**: Tropical trade winds converging toward the ITCZ, mid-latitude Westerlies with Rossby wave meanders, subtropical anticyclones (Azores & Pacific Highs), monsoon jets, polar easterlies, and continental surface-friction damping.
  - **Upper Jet Stream (250 hPa)**: High-altitude planetary wave cores peaking above `65 m/s`.
  - **Ocean Currents**: Masked to ocean basins via embedded world landmass polygons with normal-vector coastal deflection, capturing the Gulf Stream, Kuroshio, Agulhas, Equatorial Countercurrent, and Antarctic Circumpolar Current.
- **Underlying Raster Pixel & Grid Inspection**: Toggle **Pixels On** to render the raw `360 × 180` velocity heatmap (`imageSmoothingEnabled = false`) beneath flowing streamlines, along with optional **Cell Grid** borders, **Coasts**, and **30° Graticule** overlays.
- **Live Crosshair & Vector Probe**: Hover anywhere or click to pin a probe reticle showing exact `Lat / Lon`, discrete raster cell `[col, row]` (`Land`/`Ocean`), **Bilinear Interpolated `(U, V)`** vs. **Raw Cell `(U, V)`**, magnitude, compass bearing (`0°–359°` + octant), and a live directional compass needle.
- **Camera Pan & Zoom**: Mouse-wheel cursor-centered zoom (`0.85×–24×`), click-drag pan with dynamic trail buffer reprojection, `Pause/Play`, and `Reset View`.
- **Auto-Advancing Guided Product Tour**: A 9-step spotlight tour starts automatically on launch (advancing every `6–7.5s` with a live countdown bar, hover-to-pause, manual Pause/Resume, and keyboard `←`/`→`/`Space`/`Esc` navigation).
- **Custom Raster Import & Sample Export**: Load custom **JSON**, **CSV**, or **Binary Float32 (`.bin`)** velocity grids in-browser, or download a `90 × 45` sample JSON/CSV of the active field.

---

## Custom Raster Formats

### 1. JSON
Supports global or bounded grids:
```json
{
  "width": 180,
  "height": 90,
  "bounds": [-180, -90, 180, 90],
  "u": [ /* width * height numbers, row-major North-to-South */ ],
  "v": [ /* width * height numbers, row-major North-to-South */ ]
}
```
*(Also accepts `{ "data": [{ "u": 0, "v": 0 }, ...] }` or a nested `"grid"` object.)*

### 2. CSV
- **4+ columns** (`lon,lat,u,v`): Automatically detects unique sorted longitudes/latitudes and grid bounds.
- **2 columns** (`u,v`): Interpreted as row-major order on a `2:1` global grid (`[-180, -90, 180, 90]`).

### 3. Binary Float32 (`.bin` / `.f32` / `.raw`)
Raw 32-bit IEEE floats (`2 × width × height` values) with an interactive configuration modal for grid dimensions and **Planar (`U…`, `V…`)** vs. **Interleaved (`U, V, …`)** layout.

---

## Technical Architecture

- **Bilinear Raster Sampling (`sampleFieldUV`)**: Maps `(lon, lat)` into cell-centered grid coordinates with periodic longitudinal wrapping (`±180°`) and latitudinal clamping (`±90°`), interpolating across the 4 nearest raster cells.
- **RK2 Particle Advection**: Advances particles stored in pre-allocated `Float32Array` buffers using 2nd-order Runge-Kutta (midpoint) integration with `cos(lat)` spherical metric scaling and cosine-weighted latitude seeding.
- **60 fps Rendering & Frame-Rate Safeguards**:
  - **16-Bucket `Path2D` Batching**: Quantizes particle speeds across the calibrated color ramp into 16 path batches, reducing thousands of line draws to 16 `stroke()` calls per frame.
  - **Offscreen Trail Compositing**: Draws particle streaks onto an offscreen `trailCanvas` faded via `destination-in` (with periodic 8-bit quantization cleanup to prevent ghost trails).
  - **Adaptive FPS Protection**: Normalizes/clamps delta-time (`dt <= 0.05s`) and monitors rolling frame time to scale active particle count gracefully under load.

---

## Local Development

```bash
npm install
npm run dev
```

Build and typecheck for production:

```bash
npm run lint
npm run build
```
