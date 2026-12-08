// Renders the app icon (1024×1024) with AppKit: graphite squircle with a hand-drawn
// sunburst: an inner disc and two rings of segments, one orange slice picked out. Run: swift scripts/make-icon.swift src-tauri/icons/source.png
import AppKit

let size: CGFloat = 1024
let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon.png"
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size), pixelsHigh: Int(size), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

// macOS icon grid: 824pt body inset 100pt, continuous corner ~185pt
let body = NSRect(x: 100, y: 100, width: 824, height: 824)
let path = NSBezierPath(roundedRect: body, xRadius: 185, yRadius: 185)
NSGraphicsContext.current?.saveGraphicsState()
let shadow = NSShadow(); shadow.shadowBlurRadius = 28; shadow.shadowOffset = NSSize(width: 0, height: -12); shadow.shadowColor = NSColor(white: 0, alpha: 0.35)
shadow.set()
NSColor(srgbRed: 0.11, green: 0.11, blue: 0.12, alpha: 1).setFill(); path.fill()
NSGraphicsContext.current?.restoreGraphicsState()
let grad = NSGradient(starting: NSColor(srgbRed: 0.24, green: 0.24, blue: 0.26, alpha: 1), ending: NSColor(srgbRed: 0.09, green: 0.09, blue: 0.10, alpha: 1))!
grad.draw(in: path, angle: -90)
// top sheen
NSGraphicsContext.current?.saveGraphicsState(); path.addClip()
NSGradient(starting: NSColor(white: 1, alpha: 0.10), ending: NSColor(white: 1, alpha: 0))!.draw(in: NSRect(x: 100, y: 560, width: 824, height: 364), angle: -90)
NSGraphicsContext.current?.restoreGraphicsState()
NSColor(white: 1, alpha: 0.12).setStroke(); let edge = NSBezierPath(roundedRect: body.insetBy(dx: 1.5, dy: 1.5), xRadius: 184, yRadius: 184); edge.lineWidth = 3; edge.stroke()

// Sunburst drawn by hand (SF Symbols may not be used in app icons).
let center = NSPoint(x: 512, y: 512)
func ring(_ r0: CGFloat, _ r1: CGFloat, _ a0: CGFloat, _ a1: CGFloat, _ color: NSColor) {
  let p = NSBezierPath()
  p.appendArc(withCenter: center, radius: r1, startAngle: a0, endAngle: a1)
  p.appendArc(withCenter: center, radius: r0, startAngle: a1, endAngle: a0, clockwise: true)
  p.close(); color.setFill(); p.fill()
  NSColor(srgbRed: 0.12, green: 0.12, blue: 0.13, alpha: 1).setStroke(); p.lineWidth = 7; p.stroke()
}
let grey = { (w: CGFloat) in NSColor(white: w, alpha: 1) }
let orange = NSColor(srgbRed: 1, green: 0.62, blue: 0.04, alpha: 1)
// inner ring: four big folders
let inner: [(CGFloat, CGFloat, NSColor)] = [(90, 250, grey(0.92)), (250, 330, grey(0.72)), (330, 30, orange), (30, 90, grey(0.55))]
for (a, b, c) in inner { ring(120, 230, a, b < a ? b + 360 : b, c) }
// outer ring: their contents
let outer: [(CGFloat, CGFloat, NSColor)] = [(90, 170, grey(0.82)), (170, 215, grey(0.66)), (215, 250, grey(0.5)), (250, 300, grey(0.6)), (300, 330, grey(0.45)), (330, 0, orange.withAlphaComponent(0.75)), (0, 30, orange.withAlphaComponent(0.5)), (30, 60, grey(0.42))]
for (a, b, c) in outer { ring(238, 330, a, b <= a ? b + 360 : b, c) }
NSColor(white: 0.94, alpha: 1).setFill(); NSBezierPath(ovalIn: NSRect(x: center.x - 92, y: center.y - 92, width: 184, height: 184)).fill()

NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
print("wrote \(out)")
