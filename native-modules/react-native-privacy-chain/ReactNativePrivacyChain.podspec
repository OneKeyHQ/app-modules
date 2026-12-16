require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "ReactNativePrivacyChain"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = package["homepage"]
  s.license      = package["license"]
  s.authors      = package["author"]

  s.platforms    = { :ios => min_ios_version_supported }
  s.source       = { :git => "https://github.com/OneKeyHQ/app-modules.git", :tag => "#{s.version}" }

  s.source_files = [
    "ios/**/*.{m,mm}",
    "cpp/**/*.{h,hpp,cpp}",
  ]

  s.vendored_frameworks = "ios/Frameworks/OneKeyPrivacyChainFFI.xcframework"
  s.frameworks = ["CFNetwork", "Foundation", "Security", "UIKit"]
  s.libraries = ["c++"]

  s.dependency "React-jsi"
  s.dependency "React-callinvoker"

  load "nitrogen/generated/ios/ReactNativePrivacyChain+autolinking.rb"
  add_nitrogen_files(s)

  install_modules_dependencies(s)
end
