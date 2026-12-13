Pod::Spec.new do |s|
  s.name           = 'CommandagiEdge'
  s.version        = '0.1.0'
  s.summary        = 'Device-consented edge bindings for CommandAGI.'
  s.description    = 'An Expo module exposing truthful platform capability and device-context bindings.'
  s.author         = 'CommandAGI'
  s.homepage       = 'https://commandagi.com'
  s.platforms      = { :ios => '15.1' }
  s.source         = { :git => '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Contacts', 'EventKit', 'ImageIO', 'PhotosUI', 'UIKit', 'UniformTypeIdentifiers'

  s.source_files = '**/*.{h,m,mm,swift}'
end
