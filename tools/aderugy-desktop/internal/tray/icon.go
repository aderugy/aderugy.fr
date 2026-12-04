// Package tray is the Windows system-tray face of the bridge.
package tray

import (
	"bytes"
	_ "embed"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"math"

	"aderugy.fr/aderugy-desktop/internal/bridge"
)

// Colors per state: green = usable, amber = working, red = error, blue =
// game mode (solver off on purpose), grey = no solver.
func StateColor(s bridge.State) color.RGBA {
	switch s {
	case bridge.StateGameMode:
		return color.RGBA{0x0e, 0xa5, 0xe9, 0xff}
	case bridge.StateReady, bridge.StateIdle:
		return color.RGBA{0x1f, 0x9d, 0x55, 0xff}
	case bridge.StateBusy, bridge.StateStarting:
		return color.RGBA{0xe0, 0x9b, 0x0e, 0xff}
	case bridge.StateError:
		return color.RGBA{0xd2, 0x3b, 0x3b, 0xff}
	default:
		return color.RGBA{0x8a, 0x93, 0x9c, 0xff}
	}
}

//go:embed logo-32.png
var logoPNG []byte

// logo is the app's logo (internal/desktop/frontend/src/logo.svg) at 32×32.
var logo = func() image.Image {
	img, err := png.Decode(bytes.NewReader(logoPNG))
	if err != nil {
		panic("tray: logo-32.png: " + err.Error())
	}
	return img
}()

// Icon draws a 32×32 .ico: the logo with a state dot in the bottom right
// corner (where the logo's own dot is), cut out of the logo so it reads on
// any taskbar. A classic
// 32-bit BMP icon (BITMAPINFOHEADER + BGRA rows bottom-up + AND mask), which
// every Windows version loads.
func Icon(c color.RGBA) []byte {
	const n = 32
	const dotX, dotY, dotR, gap = 25.0, 25.0, 6.0, 1.6
	px := make([]byte, n*n*4)                                                   // BGRA, bottom-up
	cover := func(d float64) float64 { return math.Max(0, math.Min(1, 0.5-d)) } // 1px anti-aliasing
	b := logo.Bounds()
	for y := 0; y < n; y++ {
		for x := 0; x < n; x++ {
			fx, fy := float64(x)+0.5, float64(y)+0.5
			d := math.Hypot(fx-dotX, fy-dotY)
			// logo, faded out around the dot
			lr, lg, lb, la := logo.At(b.Min.X+x, b.Min.Y+y).RGBA() // premultiplied, 16 bit
			keep := 1 - cover(d-dotR-gap)
			r, g, bl, a := float64(lr)/65535*keep, float64(lg)/65535*keep, float64(lb)/65535*keep, float64(la)/65535*keep
			// dot, over it
			da := cover(d - dotR)
			r = float64(c.R)/255*da + r*(1-da)
			g = float64(c.G)/255*da + g*(1-da)
			bl = float64(c.B)/255*da + bl*(1-da)
			a = da + a*(1-da)
			i := ((n-1-y)*n + x) * 4
			if a > 0 { // BMP icons are straight alpha
				px[i+0], px[i+1], px[i+2] = byte(bl/a*255+0.5), byte(g/a*255+0.5), byte(r/a*255+0.5)
			}
			px[i+3] = byte(a*255 + 0.5)
		}
	}
	andRow := n / 8 // 1 bpp, 4 bytes per row, already a multiple of 4
	mask := make([]byte, andRow*n)

	var img bytes.Buffer
	hdr := struct {
		Size                   uint32
		Width, Height          int32
		Planes, BitCount       uint16
		Compression, SizeImage uint32
		XPels, YPels           int32
		ClrUsed, ClrImportant  uint32
	}{40, n, n * 2, 1, 32, 0, uint32(len(px) + len(mask)), 0, 0, 0, 0}
	_ = binary.Write(&img, binary.LittleEndian, hdr)
	img.Write(px)
	img.Write(mask)

	var out bytes.Buffer
	_ = binary.Write(&out, binary.LittleEndian, [3]uint16{0, 1, 1}) // ICONDIR
	_ = binary.Write(&out, binary.LittleEndian, struct {
		W, H, Colors, Reserved byte
		Planes, BitCount       uint16
		Bytes, Offset          uint32
	}{n, n, 0, 0, 1, 32, uint32(img.Len()), 22})
	out.Write(img.Bytes())
	return out.Bytes()
}
