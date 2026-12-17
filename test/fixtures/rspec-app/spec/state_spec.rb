RSpec.describe 'cache' do
  it 'starts empty' do
    expect(CACHE).to eq([])
  end

  it 'stores item' do
    CACHE << 'item'
    expect(CACHE).to include('item')
  end

  it 'reports size zero on boot' do
    expect(CACHE.size).to eq(0)
  end
end

RSpec.describe 'settings' do
  it 'switches locale' do
    SETTINGS['locale'] = 'tr'
    expect(SETTINGS['locale']).to eq('tr')
  end

  it 'formats with active locale' do
    # Only passes when "switches locale" ran first.
    expect(SETTINGS['locale']).to eq('tr')
  end
end
