Pod::Spec.new do |s|
  s.name           = 'CommandagiHid'
  s.version        = '1.0.0'
  s.summary        = 'HID relay peripheral — Android only; the iOS side is a declared no-op.'
  s.description    = 'Advertise this device as a Bluetooth HID mouse/keyboard so it can drive a paired host.'
  s.author         = 'CommandAGI'
  s.homepage       = 'https://commandagi.com'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: 'https://github.com/CommandAGI/commandagi.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
