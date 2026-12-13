require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'CommandagiRobot'
  s.version        = package['version'] || '0.1.0'
  s.summary        = 'Drive a wired robot (Feetech STS servo bus over USB) from the phone.'
  s.description    = 'Local Expo native module. Android drives the servo bus over USB-OTG; iOS is a no-op stub (no arbitrary USB serial under MFi).'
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

  s.source_files = "ios/**/*.{h,m,mm,swift,hpp,cpp}"
end
