require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'CommandagiDisplay'
  s.version        = package['version'] || '0.1.0'
  s.summary        = 'External displays (USB-C DisplayPort / AirPlay UIScreen) for CommandAGI presence.'
  s.description    = 'Local Expo native module: enumerate external UIScreens and present scene HTML on them via a WKWebView-backed UIWindow.'
  s.author         = 'CommandAGI'
  s.homepage       = 'https://commandagi.com'
  s.platforms      = { :ios => '15.1', :tvos => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.frameworks = 'UIKit', 'WebKit'

  s.source_files = "ios/**/*.{h,m,mm,swift,hpp,cpp}"
end
