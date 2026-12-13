require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'CommandagiSensors'
  s.version        = package['version'] || '0.1.0'
  s.summary        = 'Real device sensors (ARKit LiDAR depth + CoreBluetooth force seam) for CommandAGI worker mode.'
  s.description    = 'Local Expo native module exposing ARKit sceneDepth as cagipcd1 point clouds and a BLE force/tactile seam.'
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

  s.frameworks = 'ARKit', 'CoreBluetooth', 'CoreVideo', 'Accelerate'

  s.source_files = "ios/**/*.{h,m,mm,swift,hpp,cpp}"
end
