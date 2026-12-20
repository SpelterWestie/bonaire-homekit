// Captions an App Store screenshot the way HomeClimate 1.0.0's were: a headline and a line of text
// above the app's own screen, on the navy of the app icon. Used by ops/ios-screenshots.sh. The
// output has no alpha channel, which App Store Connect refuses.
//
//   swiftc -O ops/caption-screenshot.swift -o caption-screenshot
//   caption-screenshot <in.png> <out.png> <iphone|ipad> <headline> <text> [<width>x<height>]
//
// "\n" in the headline or the text breaks the line there, and long lines wrap. The output is the
// input's size unless <width>x<height> is given; the app's screen is scaled to fit either way. On
// iPad the screen is drawn larger and runs off the bottom edge, as the app leaves the lower half of
// the iPad's screen empty. Needs macOS: it draws with the system font.
import AppKit
import CoreText
import ImageIO
import UniformTypeIdentifiers

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data("caption-screenshot: \(message)\n".utf8))
  exit(1)
}

let args = CommandLine.arguments
guard args.count == 6 || args.count == 7, ["iphone", "ipad"].contains(args[3]) else {
  fail("usage: caption-screenshot <in.png> <out.png> <iphone|ipad> <headline> <text> [<width>x<height>]")
}
let iPad = args[3] == "ipad"
let headline = args[4].replacingOccurrences(of: "\\n", with: "\n")
let text = args[5].replacingOccurrences(of: "\\n", with: "\n")

guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: args[1]) as CFURL, nil),
  let shot = CGImageSourceCreateImageAtIndex(source, 0, nil)
else { fail("can't read \(args[1])") }

var width = shot.width
var height = shot.height
if args.count == 7 {
  let parts = args[6].split(separator: "x").compactMap { Int($0) }
  guard parts.count == 2, parts[0] > 0, parts[1] > 0 else { fail("size \(args[6]) isn't <width>x<height>") }
  (width, height) = (parts[0], parts[1])
}
let W = CGFloat(width)
let H = CGFloat(height)

// Colours from the app icon: its navy for the background and its arc for the accent bar.
func colour(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
  CGColor(
    srgbRed: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255,
    blue: CGFloat(hex & 0xFF) / 255, alpha: alpha)
}
let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!
let navyTop = colour(0x1B3A65)
let navyBottom = colour(0x0C1B31)
let textColour = colour(0xC0D8E9)
let accent = [0x42A0F5, 0x8CCBF8, 0xFDC66E, 0xF26A2C].map { colour($0) }
let frameColour = colour(0x2A456E)
let shadowColour = colour(0x040A14, 0.59)

// Sizes are in hundredths of the output's width, so every display gets the same layout. A screen
// wider for its height than an iPhone's, such as the iPhone Duo's, is measured by its height
// instead, so the caption doesn't crowd out the app's screen.
let unit = (iPad ? W : min(W, H / 2.15)) / 100
let headSize = (iPad ? 5.0 : 7.6) * unit
let textSize = (iPad ? 2.7 : 4.1) * unit
let textWidth = (iPad ? 80 : 88) * unit
let topPad = (iPad ? 5.5 : 9) * unit
let margin = (iPad ? 3.5 : 5) * unit

func systemFont(_ size: CGFloat, _ weight: NSFont.Weight) -> CTFont {
  let font = NSFont.systemFont(ofSize: size, weight: weight)
  return CTFontCreateWithFontDescriptor(font.fontDescriptor as CTFontDescriptor, size, nil)
}
let headFont = systemFont(headSize, .bold)
let textFont = systemFont(textSize, .medium)

func line(_ string: String, _ font: CTFont, _ colour: CGColor) -> CTLine {
  let attributes: [NSAttributedString.Key: Any] = [
    NSAttributedString.Key(kCTFontAttributeName as String): font,
    NSAttributedString.Key(kCTForegroundColorAttributeName as String): colour,
  ]
  return CTLineCreateWithAttributedString(NSAttributedString(string: string, attributes: attributes))
}
func lineWidth(_ l: CTLine) -> CGFloat { CGFloat(CTLineGetTypographicBounds(l, nil, nil, nil)) }

/// Breaks at "\n", then wraps each part at word boundaries to fit `limit`.
func wrap(_ string: String, _ font: CTFont, _ limit: CGFloat) -> [String] {
  string.components(separatedBy: "\n").flatMap { part -> [String] in
    var lines: [String] = []
    var current = ""
    for word in part.split(separator: " ") {
      let trial = current.isEmpty ? String(word) : current + " " + word
      if current.isEmpty || lineWidth(line(trial, font, textColour)) <= limit {
        current = trial
      } else {
        lines.append(current)
        current = String(word)
      }
    }
    return lines + [current]
  }
}

guard
  let ctx = CGContext(
    data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: sRGB,
    bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
else { fail("can't make a \(width) x \(height) image") }
// Work top-down, like the layout: y grows downwards from the top edge.
ctx.translateBy(x: 0, y: H)
ctx.scaleBy(x: 1, y: -1)
ctx.interpolationQuality = .high
ctx.textMatrix = CGAffineTransform(scaleX: 1, y: -1)

let background = CGGradient(colorsSpace: sRGB, colors: [navyTop, navyBottom] as CFArray, locations: [0, 1])!
ctx.drawLinearGradient(background, start: .zero, end: CGPoint(x: 0, y: H), options: [])

/// Draws centred lines from `y` (the top of the first line) and returns the y after the last one.
func drawLines(_ lines: [String], _ font: CTFont, _ colour: CGColor, from y: CGFloat, step: CGFloat) -> CGFloat {
  var y = y
  for string in lines {
    let l = line(string, font, colour)
    ctx.textPosition = CGPoint(x: (W - lineWidth(l)) / 2, y: y + CTFontGetAscent(font))
    CTLineDraw(l, ctx)
    y += step
  }
  return y
}

var y = drawLines(wrap(headline, headFont, textWidth), headFont, colour(0xFFFFFF), from: topPad, step: headSize * 1.16)
y += headSize * 0.22
let bar = CGRect(
  x: (W - (iPad ? 9 : 14) * unit) / 2, y: y, width: (iPad ? 9 : 14) * unit, height: max(6, 0.55 * unit))
ctx.saveGState()
ctx.clip(to: bar)
let accentGradient = CGGradient(colorsSpace: sRGB, colors: accent as CFArray, locations: [0, 1.0 / 3, 2.0 / 3, 1])!
ctx.drawLinearGradient(
  accentGradient, start: CGPoint(x: bar.minX, y: 0), end: CGPoint(x: bar.maxX, y: 0), options: [])
ctx.restoreGState()
y += bar.height + textSize * 0.9
let textBottom = drawLines(wrap(text, textFont, textWidth), textFont, textColour, from: y, step: textSize * 1.3)

// The app's screen, scaled to fit below the text (or larger, running off the bottom on iPad), in a
// thin frame with rounded corners and a soft shadow.
let aspect = CGFloat(shot.width) / CGFloat(shot.height)
var shotHeight = iPad ? H * 0.90 : min(H - textBottom - margin * 1.6, H * 0.74)
var shotWidth = shotHeight * aspect
if shotWidth > W - 2 * margin {
  shotWidth = W - 2 * margin
  shotHeight = shotWidth / aspect
}
let screen = CGRect(
  x: (W - shotWidth) / 2, y: iPad ? textBottom + margin : H - margin - shotHeight, width: shotWidth,
  height: shotHeight)
let radius = shotWidth * (iPad ? 0.045 : 0.115)
let frame = screen.insetBy(dx: -4, dy: -4)

ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -1.2 * unit), blur: 4.8 * unit, color: shadowColour)
ctx.addPath(CGPath(roundedRect: frame, cornerWidth: radius + 4, cornerHeight: radius + 4, transform: nil))
ctx.setFillColor(frameColour)
ctx.fillPath()
ctx.restoreGState()

ctx.saveGState()
ctx.addPath(CGPath(roundedRect: screen, cornerWidth: radius, cornerHeight: radius, transform: nil))
ctx.clip()
ctx.translateBy(x: screen.minX, y: screen.maxY)
ctx.scaleBy(x: 1, y: -1)
ctx.draw(shot, in: CGRect(x: 0, y: 0, width: screen.width, height: screen.height))
ctx.restoreGState()

guard let image = ctx.makeImage(),
  let destination = CGImageDestinationCreateWithURL(
    URL(fileURLWithPath: args[2]) as CFURL, UTType.png.identifier as CFString, 1, nil)
else { fail("can't write \(args[2])") }
CGImageDestinationAddImage(destination, image, nil)
guard CGImageDestinationFinalize(destination) else { fail("can't write \(args[2])") }
