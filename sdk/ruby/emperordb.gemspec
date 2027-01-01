Gem::Specification.new do |s|
  s.name = "emperordb"
  s.version = "0.1.0"
  s.summary = "Embedded EmperorDB for Ruby"
  s.authors = ["Skelpo"]
  s.license = "MIT"
  s.files = Dir["lib/**/*.rb"]
  s.required_ruby_version = ">= 2.6"
  s.add_dependency "fiddle", ">= 1.0"
end
