require 'pathname'

RSpec.describe 'math' do
  it 'adds' do
    expect(1 + 1).to eq(2)
  end

  it 'divides (bug)' do
    expect(7 / 2).to eq(4)
  end

  [1, 2].each do |n|
    it "is positive for #{n}" do
      expect(n).to be > 0
    end
  end

  it 'slow service' do
    flip = Pathname.new(__dir__).parent + '.flip'
    n = flip.exist? ? flip.read.to_i : 0
    flip.write((n + 1).to_s)
    expect(n % 2).to eq(0)
  end

  it 'is not implemented yet' do
    skip 'later'
  end
end
