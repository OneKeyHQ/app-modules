require 'xcodeproj'

project_path = 'Pods/Pods.xcodeproj'
project = Xcodeproj::Project.open(project_path)
%w[native-list pager-view].each do |component|
  name = "react-native-#{component}-Unit-Tests"
  target = project.targets.find { |candidate| candidate.name == name }
  abort "Missing test bundle: #{name}" unless target&.product_type == 'com.apple.product-type.bundle.unit-test'
  hosted = component == 'native-list'
  unless hosted
    target.dependencies.reject! do |dep|
      dep.name&.start_with?('AppHost-') || dep.target&.name&.start_with?('AppHost-')
    end
  end
  target.build_configurations.each do |config|
    settings = config.build_settings
    if hosted
      abort "Missing #{name} test host" if settings['TEST_HOST'].to_s.empty?
    else
      settings.delete('TEST_HOST')
      settings.delete('BUNDLE_LOADER')
    end
    settings['LD_RUNPATH_SEARCH_PATHS'] = [
      '$(inherited)', '@executable_path/Frameworks', '@loader_path/Frameworks',
      '$(PODS_XCFRAMEWORKS_BUILD_DIR)/hermes-engine/Pre-built',
      '$(PODS_ROOT)/hermes-engine/destroot/Library/Frameworks/universal/hermesvm.xcframework/ios-arm64_x86_64-simulator'
    ]
  end
  scheme = Xcodeproj::XCScheme.new
  scheme.add_build_target(target, false)
  scheme.add_test_target(target)
  scheme.save_as(project_path, "Linux-#{component}", true)
  puts "#{name} hosted=#{hosted} sources=#{target.source_build_phase.files.count}"
end
project.save
