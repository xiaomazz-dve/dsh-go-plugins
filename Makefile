.PHONY: test test-node

# 全部离线测试；没有 make 时运行 sh scripts/test.sh
test:
	@sh scripts/test.sh

test-node:
	@node --test local-prompt-coach/test/*.test.js
	@node --test local-learn-space/test/*.test.js
