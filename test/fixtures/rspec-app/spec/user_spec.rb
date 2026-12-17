RSpec.describe 'in another file' do
  it 'cache is clean in other file' do
    expect(CACHE).to eq([])
  end
end
