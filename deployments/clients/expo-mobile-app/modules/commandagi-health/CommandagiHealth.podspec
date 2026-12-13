require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'CommandagiHealth'
  s.version        = package['version'] || '0.1.0'
  s.summary        = 'Permission-scoped Apple Health edge integration for CommandAGI.'
  s.description    = 'A local Expo module that reads a bounded wellness summary from HealthKit after explicit user consent.'
  s.author         = 'CommandAGI'
  s.homepage       = 'https://commandagi.com'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'HealthKit'
  s.source_files = "ios/**/*.{h,m,mm,swift}"
end
