# whoflaked formatter for RSpec (>= 3.0).
#
# Loaded with:  rspec --require whoflaked_rspec.rb --format WhoflakedFormatter
#
# WHOFLAKED_OUT  path of a JSON-lines file; one record per finished example,
#                in execution order, then {"kind":"end"}.
#
# The order and the selection of examples are decided on the command line
# (--order defined|rand:SEED and example ids such as spec/a_spec.rb[1:2]).
require 'json'
require 'rspec/core'

class WhoflakedFormatter
  RSpec::Core::Formatters.register self, :start, :example_finished, :message, :dump_summary, :close

  def initialize(_output)
    @out = ENV['WHOFLAKED_OUT']
    @seq = 0
    @load_errors = 0
  end

  def start(notification)
    write(kind: 'start', examples: notification.count)
  end

  def example_finished(notification)
    ex = notification.example
    res = ex.execution_result
    status =
      case res.status
      when :passed then 'passed'
      when :failed then 'failed'
      else 'skipped' # :pending (xit, skip, pending) and nil (never ran)
      end
    id = ex.id.to_s.sub(%r{\A\./}, '')
    file = (ex.metadata[:rerun_file_path] || ex.file_path).to_s.sub(%r{\A\./}, '')
    write(
      kind: 'test',
      seq: @seq,
      id: id,
      file: file,
      description: ex.full_description.to_s,
      status: status,
      duration: ((res.run_time || 0.0) * 1000).round(3),
      error: status == 'failed' ? first_line(res.exception) : nil
    )
    @seq += 1
  end

  # Errors raised while loading a spec file are reported as messages.
  def message(notification)
    text = notification.message.to_s
    m = /error occurred while loading (\S+?)\.?(?:\s|\z)/.match(text)
    return unless m

    @load_errors += 1
    lines = text.lines.map(&:strip).reject(&:empty?)
    write(kind: 'file-error', file: m[1].sub(%r{\A\./}, ''), error: (lines[1] || lines[0]).to_s[0, 300])
  end

  def dump_summary(summary)
    extra = summary.errors_outside_of_examples_count.to_i - @load_errors
    write(kind: 'file-error', file: '.', error: "#{extra} error(s) occurred outside of examples") if extra.positive?
    @summary = summary
  end

  def close(_notification)
    write(kind: 'end', exitstatus: @summary ? (@summary.failure_count.positive? ? 1 : 0) : 1)
  end

  private

  def first_line(exception)
    return 'example failed' unless exception

    msg = exception.respond_to?(:message) ? exception.message.to_s : exception.to_s
    line = msg.lines.map(&:strip).reject(&:empty?).first.to_s
    "#{exception.class}: #{line}"[0, 300]
  end

  def write(rec)
    return unless @out

    File.open(@out, 'a:UTF-8') { |fh| fh.puts(JSON.generate(rec)) }
  end
end
