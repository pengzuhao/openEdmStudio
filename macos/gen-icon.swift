import Cocoa

let outPath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "/tmp/OpenEdmStudioIcon.png"
let size = 1024
let rect = CGRect(x: 0, y: 0, width: size, height: size)

guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
) else { exit(1) }

NSGraphicsContext.saveGraphicsState()
let ctx = NSGraphicsContext(bitmapImageRep: rep)!
NSGraphicsContext.current = ctx
let cg = ctx.cgContext

// Rounded squircle macOS app icon background
let pad: CGFloat = 72
let bgRect = rect.insetBy(dx: pad, dy: pad)
let radius: CGFloat = 200
let path = CGPath(roundedRect: bgRect, cornerWidth: radius, cornerHeight: radius, transform: nil)
cg.addPath(path)
cg.clip()

// Deep studio dark gradient (#0f172a -> #090b10)
let cs = CGColorSpaceCreateDeviceRGB()
let bgGrad = CGGradient(colorsSpace: cs, colors: [
    CGColor(red: 0.08, green: 0.11, blue: 0.18, alpha: 1.0),
    CGColor(red: 0.04, green: 0.05, blue: 0.08, alpha: 1.0),
] as CFArray, locations: [0.0, 1.0])!
cg.drawLinearGradient(bgGrad, start: CGPoint(x: 0, y: size), end: CGPoint(x: size, y: 0), options: [])

// Subtle radial teal glow in upper center
let glowGrad = CGGradient(colorsSpace: cs, colors: [
    CGColor(red: 0.18, green: 0.83, blue: 0.75, alpha: 0.28),
    CGColor(red: 0.18, green: 0.83, blue: 0.75, alpha: 0.0),
] as CFArray, locations: [0.0, 1.0])!
cg.drawRadialGradient(glowGrad, startCenter: CGPoint(x: 512, y: 540), startRadius: 20, endCenter: CGPoint(x: 512, y: 540), endRadius: 420, options: [])

// 11-bar multi-stem neon waveform (teal -> cyan -> amber -> coral)
let heights: [CGFloat] = [140, 240, 380, 290, 520, 620, 470, 340, 420, 250, 150]
let barW: CGFloat = 40
let gap: CGFloat = 24
let totalW = CGFloat(heights.count) * barW + CGFloat(heights.count - 1) * gap
let startX = (CGFloat(size) - totalW) / 2.0

for (idx, h) in heights.enumerated() {
    let x = startX + CGFloat(idx) * (barW + gap)
    let y = (CGFloat(size) - h) / 2.0
    let barRect = CGRect(x: x, y: y, width: barW, height: h)
    let barPath = CGPath(roundedRect: barRect, cornerWidth: barW / 2, cornerHeight: barW / 2, transform: nil)
    cg.saveGState()
    cg.addPath(barPath)
    cg.clip()
    let t = CGFloat(idx) / CGFloat(heights.count - 1)
    let cTop: CGColor
    let cBot: CGColor
    if t < 0.55 {
        cTop = CGColor(red: 0.18, green: 0.85, blue: 0.75, alpha: 1.0)
        cBot = CGColor(red: 0.22, green: 0.65, blue: 0.96, alpha: 1.0)
    } else {
        cTop = CGColor(red: 0.96, green: 0.62, blue: 0.15, alpha: 1.0)
        cBot = CGColor(red: 0.95, green: 0.36, blue: 0.56, alpha: 1.0)
    }
    let barGrad = CGGradient(colorsSpace: cs, colors: [cTop, cBot] as CFArray, locations: [0.0, 1.0])!
    cg.drawLinearGradient(barGrad, start: CGPoint(x: x, y: y + h), end: CGPoint(x: x, y: y), options: [])
    cg.restoreGState()
}

// Crisp subtle inner border
cg.resetClip()
cg.addPath(path)
cg.setStrokeColor(CGColor(red: 1, green: 1, blue: 1, alpha: 0.14))
cg.setLineWidth(6)
cg.strokePath()

NSGraphicsContext.restoreGraphicsState()

guard let png = rep.representation(using: .png, properties: [:]) else { exit(1) }
try png.write(to: URL(fileURLWithPath: outPath))
print("Icon PNG generated:", outPath)
