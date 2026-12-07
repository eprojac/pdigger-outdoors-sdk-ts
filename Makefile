# make test   the tests in Docker, with no network, on Node 26 and then on Node 22: types, lint, format, the build,
#             tests at 100 % coverage, the documents' code, a user's view of the package, the API reference
#             (make test-26 and make test-22 run one; make test DOCKER_BUILD_FLAGS=--no-cache rebuilds the images)
# make check  the same in your own environment (npm ci first)
# make docs   the API reference in docs/api
# make clean  remove what was built, coverage data and the API reference

IMAGE := pdigger-outdoors-sdk-ts-test
# the bases of Dockerfile.test: the newest Node LTS (image $(IMAGE)) and the oldest one tested (image $(IMAGE):node22)
NODE_NEW := 26
NODE_OLD := 22
DOCKER_BUILD_FLAGS ?=
DOCKER_RUN_FLAGS ?=

.PHONY: test test-$(NODE_NEW) test-$(NODE_OLD) image image-$(NODE_OLD) check docs clean

test: test-$(NODE_NEW) test-$(NODE_OLD)

test-$(NODE_NEW): image
	docker run --rm --network none $(DOCKER_RUN_FLAGS) $(IMAGE)

test-$(NODE_OLD): image-$(NODE_OLD)
	docker run --rm --network none $(DOCKER_RUN_FLAGS) $(IMAGE):node$(NODE_OLD)

image:
	docker build $(DOCKER_BUILD_FLAGS) -t $(IMAGE) -f Dockerfile.test .

image-$(NODE_OLD):
	docker build $(DOCKER_BUILD_FLAGS) --build-arg NODE=$(NODE_OLD) -t $(IMAGE):node$(NODE_OLD) -f Dockerfile.test .

check:
	npm run check

docs:
	npm run docs

clean:
	npm run clean
