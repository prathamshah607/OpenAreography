// Every tile source, as data. All keyless and CORS-enabled.
//
// The tiling everywhere is geographic (equirectangular, Mars 2000 sphere) with
// 2×1 tiles at level 0 and rows counted from the north, so a tile at one level
// maps onto any other source's tiles by plain quadtree arithmetic.
//
// The surface colour comes from exactly two sources, fused on the GPU by
// FusedImageryProvider:
//   - Viking MDIM 2.1 colour, 232 m: colour and overall brightness (albedo)
//   - CTX global mosaic, ~5 m: spatial detail only

const TREK = 'https://trek.nasa.gov/tiles/Mars/EQ'
const trek = (layer: string, ext = 'png') => `${TREK}/${layer}/1.0.0/default/default028mm/{z}/{y}/{x}.${ext}`

export interface TileSource {
  /** {z} level, {x} column, {y} row from the north */
  url: string
  /** pixels per tile edge */
  tileSize: number
  /** deepest level the server really has */
  maximumLevel: number
  credit: string
}

/**
 * Viking MDIM 2.1 colour, 256 px/° (≈232 m). USGS/NASA Ames made it by warping
 * the older 925 m Viking colour mosaic (red and violet filters, green
 * synthesized) and blending it over the 232 m MDIM 2.1 greyscale mosaic. So its
 * brightness is resolved at 232 m and its colour only at about 925 m.
 * Level 7 × 256 px = 0.00549°/px.
 */
export const VIKING: TileSource = {
  url: trek('Mars_Viking_MDIM21_ClrMosaic_global_232m', 'jpg'),
  tileSize: 256,
  maximumLevel: 7,
  credit: 'Viking MDIM 2.1 colour: NASA/JPL/USGS via Solar System Treks',
}

/**
 * CTX global mosaic beta01 (Murray Lab), greyscale, 500–800 nm broadband.
 * 512 px tiles; level 12 = 8.58e-5°/px ≈ 5.1 m. Pure black = no data.
 * Individual images were photometrically normalised, which removes their
 * long-wavelength brightness variations, so only CTX's fine detail is trusted.
 */
export const CTX: TileSource & { vikingLevel: number } = {
  url: 'https://astro.arcgis.com/arcgis/rest/services/OnMars/CTX/MapServer/tile/{z}/{y}/{x}',
  tileSize: 512,
  maximumLevel: 12,
  /** CTX level whose pixels match Viking's (6 × 512 px = 0.00549°/px) */
  vikingLevel: 6,
  credit: 'CTX beta01 mosaic: NASA/JPL/MSSS/The Murray Lab (Caltech), hosted by Esri',
}

export const DEM: DemSource = {
  url: trek('Mars_MGS_MOLA_DEM_mosaic_global_463m_8'),
  maximumLevel: 5,
  encoding: { kind: 'gray8', min: -8200, max: 21200 },
  credit: 'Elevation: MGS MOLA, NASA/JPL Solar System Treks',
}

/** The same MOLA heights as image tiles (256 px, 8-bit grey + alpha), for the elevation colour mode. */
export const DEM_TILES: TileSource & { encoding: DemEncoding } = {
  url: DEM.url,
  tileSize: 256,
  maximumLevel: DEM.maximumLevel,
  encoding: DEM.encoding,
  credit: DEM.credit,
}

export interface DemSource {
  url: string
  /** deepest level the server has; Cesium upsamples past it */
  maximumLevel: number
  /** how a pixel becomes metres */
  encoding: DemEncoding
  credit: string
}

export type DemEncoding =
  /** 8-bit grey, linearly mapped onto [min, max] metres; alpha 0 = no data */
  { kind: 'gray8'; min: number; max: number }
