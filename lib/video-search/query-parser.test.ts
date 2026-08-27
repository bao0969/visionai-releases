import assert from 'node:assert/strict';
import test from 'node:test';
import { parseVideoSearchQuery } from './query-parser.ts';

test('parses person, clothing color, gate, and explicit hours', () => {
  const parsed = parseVideoSearchQuery('Tìm người mặc áo đỏ ở cổng từ 14h đến 16h');
  assert.equal(parsed.objectType, 'person');
  assert.equal(parsed.attributes.clothing_color, 'red');
  assert.equal(parsed.zoneOrCamera, 'cong');
  assert.ok(parsed.startTime && parsed.endTime);
});

test('parses vehicle color, parking, and last night', () => {
  const parsed = parseVideoSearchQuery('Có xe trắng nào vào bãi xe tối qua không?');
  assert.equal(parsed.objectType, 'car');
  assert.equal(parsed.attributes.vehicle_color, 'white');
  assert.equal(parsed.zoneOrCamera, 'bai xe');
  assert.ok(parsed.startTime && parsed.endTime);
});

test('parses required object, camera, time, and count variants', () => {
  assert.equal(parseVideoSearchQuery('Tìm người xuất hiện sau 22h').objectType, 'person');
  assert.ok(parseVideoSearchQuery('Tìm người xuất hiện sau 22h').startTime);
  assert.equal(parseVideoSearchQuery('Tìm xe hôm nay').objectType, 'car');
  assert.equal(parseVideoSearchQuery('Tìm người ở camera 3').zoneOrCamera, 'camera 3');
  const crowd = parseVideoSearchQuery('Tìm đoạn có 3 người đứng trước cổng');
  assert.equal(crowd.objectType, 'person');
  assert.equal(crowd.count, 3);
  assert.equal(crowd.zoneOrCamera, 'cong');
});

test('maps supported COCO object categories', () => {
  assert.equal(parseVideoSearchQuery('xe máy').objectType, 'motorcycle');
  assert.equal(parseVideoSearchQuery('xe tải').objectType, 'truck');
  assert.equal(parseVideoSearchQuery('xe đạp').objectType, 'bicycle');
  assert.equal(parseVideoSearchQuery('động vật').objectType, 'animal');
});

test('empty and garbage input never throw', () => {
  assert.deepEqual(parseVideoSearchQuery(''), { attributes: {} });
  assert.doesNotThrow(() => parseVideoSearchQuery('\u0000 !!! ??? 你好'));
  assert.deepEqual(parseVideoSearchQuery('\u0000 !!! ??? 你好'), { attributes: {} });
});

test('parses audited natural-language query forms', () => {
  assert.deepEqual(
    { objectType: parseVideoSearchQuery('tìm người ở cửa chính').objectType, zone: parseVideoSearchQuery('tìm người ở cửa chính').zoneOrCamera },
    { objectType: 'person', zone: 'cua chinh' },
  );
  const yard = parseVideoSearchQuery('ai xuất hiện ở sân trước sáng nay');
  assert.equal(yard.objectType, 'person');
  assert.equal(yard.zoneOrCamera, 'san truoc');
  assert.ok(yard.startTime && yard.endTime);
  const evening = parseVideoSearchQuery('tìm người áo đỏ lúc 8 giờ tối');
  assert.equal(evening.objectType, 'person');
  assert.equal(evening.attributes.clothing_color, 'red');
  assert.ok(evening.startTime?.includes('T13:00:00.000Z'));
  const yesterday = parseVideoSearchQuery('tìm xe ở cổng hôm qua');
  assert.equal(yesterday.objectType, 'car');
  assert.equal(yesterday.zoneOrCamera, 'cong');
  assert.ok(yesterday.startTime && yesterday.endTime);
  const backDoor = parseVideoSearchQuery('có ai đi vào khu vực cửa sau chiều nay không');
  assert.equal(backDoor.objectType, 'person');
  assert.equal(backDoor.zoneOrCamera, 'cua sau');
  assert.ok(backDoor.startTime && backDoor.endTime);
});
